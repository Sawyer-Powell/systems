use std::collections::BTreeMap;
use std::env;
use std::ffi::OsStr;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Target {
    Core,
    Change(String),
}

impl Target {
    pub fn label(&self) -> String {
        match self {
            Target::Core => "core".to_string(),
            Target::Change(id) => format!("change:{id}"),
        }
    }

    fn staging_name(&self) -> &str {
        match self {
            Target::Core => "core",
            Target::Change(id) => id,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StagingMode {
    Copy,
    SymlinkEditable,
}

#[derive(Debug)]
pub struct StagedTarget {
    pub staging_root: PathBuf,
    pub model_files: Vec<PathBuf>,
    pub default_files: Vec<PathBuf>,
}

#[derive(Debug)]
struct SourceFile {
    path: PathBuf,
    editable: bool,
}

pub fn discover_targets(root: &Path) -> Result<Vec<Target>, String> {
    let mut targets = vec![Target::Core];
    let changes_dir = root.join("openspec").join("changes");
    if !changes_dir.is_dir() {
        return Ok(targets);
    }

    let entries = fs::read_dir(&changes_dir)
        .map_err(|err| format!("failed to read {}: {err}", changes_dir.display()))?;
    let mut ids = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|err| format!("failed to read changes directory: {err}"))?;
        let file_type = entry
            .file_type()
            .map_err(|err| format!("failed to inspect {}: {err}", entry.path().display()))?;
        if !file_type.is_dir() {
            continue;
        }
        let id = entry.file_name().to_string_lossy().into_owned();
        if id == "archive" {
            continue;
        }
        let model_dir = entry.path().join("model");
        if !model_dir.is_dir() {
            continue;
        }
        let mut model_entries = fs::read_dir(&model_dir)
            .map_err(|err| format!("failed to read {}: {err}", model_dir.display()))?;
        if model_entries.next().is_some() {
            ids.push(id);
        }
    }
    ids.sort();
    targets.extend(ids.into_iter().map(Target::Change));
    Ok(targets)
}

fn model_files(dir: &Path, repo_rel: &Path) -> Result<Vec<(PathBuf, PathBuf)>, String> {
    let mut files = Vec::new();
    let mut pending = vec![(dir.to_path_buf(), PathBuf::new())];
    while let Some((current, rel_dir)) = pending.pop() {
        let entries = fs::read_dir(&current)
            .map_err(|err| format!("failed to read {}: {err}", current.display()))?;
        for entry in entries {
            let entry =
                entry.map_err(|err| format!("failed to read {}: {err}", current.display()))?;
            let rel_path = rel_dir.join(entry.file_name());
            let file_type = entry
                .file_type()
                .map_err(|err| format!("failed to inspect {}: {err}", entry.path().display()))?;
            if file_type.is_dir() {
                pending.push((entry.path(), rel_path));
                continue;
            }
            if rel_path.extension() != Some(OsStr::new("md")) {
                return Err(format!(
                    "rejected non-.md model source: {}",
                    repo_rel.join(&rel_path).display()
                ));
            }
            files.push((rel_path, entry.path()));
        }
    }
    files.sort_by(|left, right| left.0.cmp(&right.0));
    Ok(files)
}

pub fn resolve_target(root: &Path, name: &str) -> Result<Target, String> {
    let targets = discover_targets(root)?;
    if name == "core" {
        return Ok(Target::Core);
    }
    for target in &targets {
        if let Target::Change(id) = target {
            if id == name {
                return Ok(target.clone());
            }
        }
    }
    let valid: Vec<String> = targets
        .iter()
        .map(|target| match target {
            Target::Core => "core".to_string(),
            Target::Change(id) => id.clone(),
        })
        .collect();
    Err(format!(
        "unknown target '{name}'; valid targets: {}",
        valid.join(", ")
    ))
}

fn collect_sources(root: &Path, target: &Target) -> Result<BTreeMap<PathBuf, SourceFile>, String> {
    let alloy_dir = root.join("alloy");
    if !alloy_dir.is_dir() {
        return Err(format!(
            "core model directory not found: {}",
            alloy_dir.display()
        ));
    }
    let core_editable = matches!(target, Target::Core);
    let mut sources = BTreeMap::new();
    for (rel, path) in model_files(&alloy_dir, Path::new("alloy"))? {
        sources.insert(
            rel,
            SourceFile {
                path,
                editable: core_editable,
            },
        );
    }

    if let Target::Change(id) = target {
        let relative_dir = Path::new("openspec").join("changes").join(id).join("model");
        let model_dir = root.join(&relative_dir);
        if !model_dir.is_dir() {
            return Err(format!(
                "change model directory missing: {}",
                model_dir.display()
            ));
        }
        for (rel, path) in model_files(&model_dir, &relative_dir)? {
            sources.insert(
                rel,
                SourceFile {
                    path,
                    editable: true,
                },
            );
        }
    }
    Ok(sources)
}

fn symlink_source(source: &Path, dest: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        let source = fs::canonicalize(source)
            .map_err(|err| format!("failed to resolve {}: {err}", source.display()))?;
        std::os::unix::fs::symlink(&source, dest).map_err(|err| {
            format!(
                "failed to symlink {} at {}: {err}",
                source.display(),
                dest.display()
            )
        })
    }
    #[cfg(not(unix))]
    {
        let _ = (source, dest);
        Err("symlink staging is not supported on this platform".to_string())
    }
}

fn stage_sources(
    sources: &BTreeMap<PathBuf, SourceFile>,
    staged_alloy: &Path,
    mode: StagingMode,
) -> Result<(), String> {
    for (rel, source) in sources {
        let dest = staged_alloy.join(rel);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)
                .map_err(|err| format!("failed to create {}: {err}", parent.display()))?;
        }
        if mode == StagingMode::SymlinkEditable && source.editable {
            symlink_source(&source.path, &dest)?;
        } else {
            fs::copy(&source.path, &dest).map_err(|err| {
                format!(
                    "failed to stage {} at {}: {err}",
                    source.path.display(),
                    dest.display()
                )
            })?;
        }
    }
    Ok(())
}

pub fn stage_target(root: &Path, target: &Target) -> Result<StagedTarget, String> {
    stage_target_with_mode(root, target, StagingMode::Copy)
}

pub fn stage_target_with_mode(
    root: &Path,
    target: &Target,
    mode: StagingMode,
) -> Result<StagedTarget, String> {
    let sources = collect_sources(root, target)?;
    let check_dir = root.join(".alloy-check");
    if check_dir.exists() {
        fs::remove_dir_all(&check_dir).map_err(|err| {
            format!(
                "failed to recreate staging directory {}: {err}",
                check_dir.display()
            )
        })?;
    }
    let staging_root = check_dir.join(target.staging_name());
    let staged_alloy = staging_root.join("alloy");
    fs::create_dir_all(&staged_alloy)
        .map_err(|err| format!("failed to create {}: {err}", staged_alloy.display()))?;
    stage_sources(&sources, &staged_alloy, mode)?;

    let model_files = sources
        .keys()
        .map(|rel| PathBuf::from("alloy").join(rel))
        .collect();
    let default_files = sources
        .iter()
        .filter(|(_, source)| source.editable)
        .map(|(rel, _)| PathBuf::from("alloy").join(rel))
        .collect();
    Ok(StagedTarget {
        staging_root,
        model_files,
        default_files,
    })
}

fn available_modules(staged: &StagedTarget) -> String {
    staged
        .model_files
        .iter()
        .map(|path| path.display().to_string())
        .collect::<Vec<_>>()
        .join(", ")
}

fn staged_module_path(requested: &str) -> Result<PathBuf, String> {
    let path = Path::new(requested);
    if requested.is_empty() || path.is_absolute() {
        return Err(format!(
            "invalid model path '{requested}': expected a relative .md path under alloy/"
        ));
    }
    let mut rel = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Normal(part) => rel.push(part),
            _ => {
                return Err(format!(
                    "invalid model path '{requested}': expected a relative .md path under alloy/"
                ))
            }
        }
    }
    if rel.as_os_str().is_empty() || rel.extension() != Some(OsStr::new("md")) {
        return Err(format!(
            "invalid model path '{requested}': expected a relative .md path under alloy/"
        ));
    }
    Ok(PathBuf::from("alloy").join(rel))
}

pub fn select_staged_files(
    staged: &StagedTarget,
    requested: &[String],
) -> Result<Vec<PathBuf>, String> {
    if requested.is_empty() {
        return Ok(staged.default_files.clone());
    }
    let mut selected = Vec::new();
    for requested_path in requested {
        let staged_rel = match staged_module_path(requested_path) {
            Ok(path) => path,
            Err(err) => {
                return Err(format!(
                    "{err}; available staged modules: {}",
                    available_modules(staged)
                ))
            }
        };
        if !staged.model_files.iter().any(|file| file == &staged_rel) {
            return Err(format!(
                "unknown staged module '{requested_path}'; available staged modules: {}",
                available_modules(staged)
            ));
        }
        selected.push(staged_rel);
    }
    Ok(selected)
}

fn is_executable(path: &Path) -> bool {
    let Ok(metadata) = fs::metadata(path) else {
        return false;
    };
    if !metadata.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

pub fn resolve_alloy_from(
    alloy_bin: Option<&OsStr>,
    path_var: Option<&OsStr>,
) -> Result<PathBuf, String> {
    if let Some(bin) = alloy_bin {
        if !bin.is_empty() {
            let path = PathBuf::from(bin);
            if !is_executable(&path) {
                return Err(format!(
                    "ALLOY_BIN does not point to an executable file: {}",
                    path.display()
                ));
            }
            return Ok(path);
        }
    }
    if let Some(path_var) = path_var {
        for dir in env::split_paths(path_var) {
            let candidate = dir.join("alloy6");
            if is_executable(&candidate) {
                return Ok(candidate);
            }
        }
    }
    Err("Alloy 6.2.0 not found: set ALLOY_BIN or add alloy6 to PATH".to_string())
}

pub fn verify_alloy_version(alloy: &Path) -> Result<(), String> {
    let output = Command::new(alloy).arg("version").output().map_err(|err| {
        format!(
            "failed to run Alloy version check with {}: {err}",
            alloy.display()
        )
    })?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "Alloy version check failed with {} ({}): {}",
            alloy.display(),
            output.status,
            stderr.trim()
        ));
    }
    let version = String::from_utf8_lossy(&output.stdout);
    let version = version.trim();
    if version != "6.2.0" {
        return Err(format!(
            "Alloy version must be 6.2.0, found '{}' at {}",
            version,
            alloy.display()
        ));
    }
    Ok(())
}

pub fn check_target(root: &Path, alloy: &Path, target: &Target) -> Result<(), String> {
    let staged = stage_target(root, target)?;
    let output_root = staged.staging_root.join(".alloy-output");
    let mut failures = Vec::new();
    for (idx, rel) in staged.model_files.iter().enumerate() {
        let status = Command::new(alloy)
            .arg("exec")
            .arg("-f")
            .arg("-t")
            .arg("text")
            .arg("-o")
            .arg(output_root.join(idx.to_string()))
            .arg(rel)
            .current_dir(&staged.staging_root)
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit())
            .status()
            .map_err(|err| {
                format!(
                    "failed to execute Alloy for staged file {}: {err}",
                    rel.display()
                )
            })?;
        if !status.success() {
            failures.push(format!("{} ({status})", rel.display()));
        }
    }
    if failures.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "Alloy execution failed for staged file(s): {}",
            failures.join(", ")
        ))
    }
}

fn try_run_model_check(root: &Path, target_name: Option<&str>) -> Result<(), String> {
    let root = fs::canonicalize(root)
        .map_err(|err| format!("cannot resolve repository root {}: {err}", root.display()))?;
    let targets = match target_name {
        Some(name) => vec![resolve_target(&root, name)?],
        None => discover_targets(&root)?,
    };
    let alloy = resolve_alloy_from(
        env::var_os("ALLOY_BIN").as_deref(),
        env::var_os("PATH").as_deref(),
    )?;
    verify_alloy_version(&alloy)?;

    let mut failed_targets = Vec::new();
    for target in targets {
        let label = target.label();
        println!("==> {label}");
        match check_target(&root, &alloy, &target) {
            Ok(()) => println!("{label}: ok"),
            Err(err) => {
                eprintln!("{label}: failed: {err}");
                failed_targets.push(label);
            }
        }
    }
    if failed_targets.is_empty() {
        println!("model check: all targets passed");
        Ok(())
    } else {
        Err(format!("failed targets: {}", failed_targets.join(", ")))
    }
}

pub fn run_model_check(root: &Path, target: Option<&str>) -> i32 {
    match try_run_model_check(root, target) {
        Ok(()) => 0,
        Err(err) => {
            eprintln!("model check failed: {err}");
            1
        }
    }
}

fn try_run_model_gui(root: &Path, target_name: &str, files: &[String]) -> Result<(), String> {
    let root = fs::canonicalize(root)
        .map_err(|err| format!("cannot resolve repository root {}: {err}", root.display()))?;
    let alloy = resolve_alloy_from(
        env::var_os("ALLOY_BIN").as_deref(),
        env::var_os("PATH").as_deref(),
    )?;
    verify_alloy_version(&alloy)?;

    let target = resolve_target(&root, target_name)?;
    let staged = stage_target_with_mode(&root, &target, StagingMode::SymlinkEditable)?;
    let selected = select_staged_files(&staged, files)?;
    let status = Command::new(&alloy)
        .arg("gui")
        .args(&selected)
        .current_dir(&staged.staging_root)
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .status()
        .map_err(|err| {
            format!(
                "failed to execute Alloy GUI with {}: {err}",
                alloy.display()
            )
        })?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("Alloy GUI failed ({status})"))
    }
}

pub fn run_model_gui(root: &Path, target: &str, files: &[String]) -> i32 {
    match try_run_model_gui(root, target, files) {
        Ok(()) => 0,
        Err(err) => {
            eprintln!("model gui failed: {err}");
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static TEMP_COUNTER: AtomicUsize = AtomicUsize::new(0);

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let counter = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = env::temp_dir().join(format!(
                "alloy-model-check-{name}-{}-{nanos}-{counter}",
                std::process::id()
            ));
            fs::create_dir_all(&path).unwrap();
            TempDir(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn write_file(root: &Path, rel: &str, content: &str) {
        let path = root.join(rel);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, content).unwrap();
    }

    fn make_script(dir: &Path, name: &str, version: &str) -> PathBuf {
        let path = dir.join(name);
        fs::write(
            &path,
            format!(
                "#!/bin/sh\nif [ \"$1\" = version ]; then echo {version}; exit 0; fi\nexit 0\n"
            ),
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = fs::metadata(&path).unwrap().permissions();
            perms.set_mode(0o755);
            fs::set_permissions(&path, perms).unwrap();
        }
        path
    }

    #[test]
    fn discovers_core_and_active_changes_with_model_dirs() {
        let temp = TempDir::new("discover");
        let root = temp.path();
        write_file(root, "alloy/core.md", "module alloy/core\n");
        write_file(
            root,
            "openspec/changes/active-b/model/sub/part.md",
            "module alloy/sub/part\n",
        );
        write_file(
            root,
            "openspec/changes/active-a/model/core.md",
            "module alloy/core\n",
        );
        write_file(
            root,
            "openspec/changes/als-only/model/legacy.als",
            "module alloy/legacy\n",
        );
        fs::create_dir_all(root.join("openspec/changes/empty/model")).unwrap();
        fs::create_dir_all(root.join("openspec/changes/no-model")).unwrap();
        write_file(
            root,
            "openspec/changes/archive/old/model/old.md",
            "module alloy/old\n",
        );

        assert_eq!(
            discover_targets(root).unwrap(),
            vec![
                Target::Core,
                Target::Change("active-a".to_string()),
                Target::Change("active-b".to_string()),
                Target::Change("als-only".to_string()),
            ]
        );
    }

    #[test]
    fn stages_core_replaces_adds_and_leaves_sources_unchanged() {
        let temp = TempDir::new("stage");
        let root = temp.path();
        write_file(root, "alloy/core.md", "core original\n");
        write_file(root, "alloy/nested/keep.md", "core nested\n");
        write_file(
            root,
            "openspec/changes/demo/model/core.md",
            "overlay replacement\n",
        );
        write_file(
            root,
            "openspec/changes/demo/model/extra.md",
            "overlay addition\n",
        );
        write_file(root, ".alloy-check/core/alloy/stale.md", "stale\n");

        let core = stage_target(root, &Target::Core).unwrap();
        assert_eq!(core.staging_root, root.join(".alloy-check/core"));
        assert_eq!(
            core.model_files,
            vec![
                PathBuf::from("alloy/core.md"),
                PathBuf::from("alloy/nested/keep.md")
            ]
        );
        assert!(!core.staging_root.join("alloy/stale.md").exists());
        assert!(!core.staging_root.join("alloy/extra.md").exists());

        let staged = stage_target(root, &Target::Change("demo".to_string())).unwrap();
        assert_eq!(staged.staging_root, root.join(".alloy-check/demo"));
        assert_eq!(
            staged.model_files,
            vec![
                PathBuf::from("alloy/core.md"),
                PathBuf::from("alloy/extra.md"),
                PathBuf::from("alloy/nested/keep.md")
            ]
        );
        assert_eq!(
            fs::read_to_string(staged.staging_root.join("alloy/core.md")).unwrap(),
            "overlay replacement\n"
        );
        assert_eq!(
            fs::read_to_string(staged.staging_root.join("alloy/extra.md")).unwrap(),
            "overlay addition\n"
        );
        assert!(!root.join(".alloy-check/core/alloy/core.md").exists());
        assert_eq!(
            fs::read_to_string(root.join("alloy/core.md")).unwrap(),
            "core original\n"
        );
        assert_eq!(
            fs::read_to_string(root.join("openspec/changes/demo/model/core.md")).unwrap(),
            "overlay replacement\n"
        );
    }

    #[test]
    fn rejects_non_markdown_sources_in_core_and_change_overlays() {
        let temp = TempDir::new("reject-als");
        let root = temp.path();
        write_file(root, "alloy/core.md", "module alloy/core\n");
        write_file(root, "alloy/plain.als", "module alloy/plain\n");
        let err = stage_target(root, &Target::Core).unwrap_err();
        assert!(err.contains("alloy/plain.als"), "{err}");

        let temp = TempDir::new("reject-change-als");
        let root = temp.path();
        write_file(root, "alloy/core.md", "module alloy/core\n");
        write_file(
            root,
            "openspec/changes/bad/model/legacy.als",
            "module alloy/legacy\n",
        );
        let err = stage_target(root, &Target::Change("bad".to_string())).unwrap_err();
        assert!(
            err.contains("openspec/changes/bad/model/legacy.als"),
            "{err}"
        );
    }

    #[test]
    fn resolves_alloy_and_validates_version() {
        let temp = TempDir::new("alloy-bin");
        let root = temp.path();
        let success = make_script(root, "alloy6", "6.2.0");
        let resolved = resolve_alloy_from(Some(success.as_os_str()), None).unwrap();
        assert_eq!(resolved, success);
        assert!(verify_alloy_version(&resolved).is_ok());
        assert_eq!(
            resolve_alloy_from(None, Some(root.as_os_str())).unwrap(),
            success
        );

        let err = resolve_alloy_from(Some(OsStr::new("/nonexistent")), None).unwrap_err();
        assert!(err.contains("ALLOY_BIN"), "{err}");
        let err = resolve_alloy_from(None, Some(OsStr::new("/nonexistent-dir"))).unwrap_err();
        assert!(err.contains("not found"), "{err}");

        let mismatch = make_script(root, "alloy-old", "6.1.0");
        let err = verify_alloy_version(&mismatch).unwrap_err();
        assert!(err.contains("6.2.0") && err.contains("6.1.0"), "{err}");
    }

    fn is_symlink(path: &Path) -> bool {
        fs::symlink_metadata(path).unwrap().file_type().is_symlink()
    }

    fn assert_symlink_to(staged: &Path, source: &Path) {
        assert!(is_symlink(staged), "{} is not a symlink", staged.display());
        let target = fs::read_link(staged).unwrap();
        assert_eq!(
            fs::canonicalize(target).unwrap(),
            fs::canonicalize(source).unwrap()
        );
    }

    #[test]
    fn check_staging_copies_while_gui_staging_symlinks_editable_sources() {
        let temp = TempDir::new("stage-modes");
        let root = temp.path();
        write_file(root, "alloy/core.md", "core\n");
        write_file(root, "alloy/nested/keep.md", "nested\n");
        write_file(
            root,
            "openspec/changes/demo/model/core.md",
            "overlay core\n",
        );
        write_file(
            root,
            "openspec/changes/demo/model/extra.md",
            "overlay extra\n",
        );

        let check_change = stage_target(root, &Target::Change("demo".to_string())).unwrap();
        for rel in ["alloy/core.md", "alloy/extra.md", "alloy/nested/keep.md"] {
            assert!(!is_symlink(&check_change.staging_root.join(rel)));
        }

        let gui_change = stage_target_with_mode(
            root,
            &Target::Change("demo".to_string()),
            StagingMode::SymlinkEditable,
        )
        .unwrap();
        assert_symlink_to(
            &gui_change.staging_root.join("alloy/core.md"),
            &root.join("openspec/changes/demo/model/core.md"),
        );
        assert_symlink_to(
            &gui_change.staging_root.join("alloy/extra.md"),
            &root.join("openspec/changes/demo/model/extra.md"),
        );
        assert!(!is_symlink(
            &gui_change.staging_root.join("alloy/nested/keep.md")
        ));

        let check_core = stage_target(root, &Target::Core).unwrap();
        assert!(!is_symlink(&check_core.staging_root.join("alloy/core.md")));
        assert!(!is_symlink(
            &check_core.staging_root.join("alloy/nested/keep.md")
        ));

        let gui_core =
            stage_target_with_mode(root, &Target::Core, StagingMode::SymlinkEditable).unwrap();
        assert_symlink_to(
            &gui_core.staging_root.join("alloy/core.md"),
            &root.join("alloy/core.md"),
        );
        assert_symlink_to(
            &gui_core.staging_root.join("alloy/nested/keep.md"),
            &root.join("alloy/nested/keep.md"),
        );
    }

    #[test]
    fn resolves_target_names_and_lists_valid_targets() {
        let temp = TempDir::new("resolve-target");
        let root = temp.path();
        write_file(root, "alloy/core.md", "core\n");
        write_file(root, "openspec/changes/demo/model/core.md", "overlay\n");
        fs::create_dir_all(root.join("openspec/changes/empty/model")).unwrap();
        fs::create_dir_all(root.join("openspec/changes/no-model")).unwrap();
        write_file(root, "openspec/changes/archive/old/model/old.md", "old\n");

        assert_eq!(resolve_target(root, "core").unwrap(), Target::Core);
        assert_eq!(
            resolve_target(root, "demo").unwrap(),
            Target::Change("demo".to_string())
        );
        let err = resolve_target(root, "missing").unwrap_err();
        assert!(err.contains("unknown target 'missing'"), "{err}");
        assert!(err.contains("valid targets:"), "{err}");
        assert!(err.contains("core") && err.contains("demo"), "{err}");
        assert!(!err.contains("archive"), "{err}");
        assert!(!err.contains("empty"), "{err}");
        assert!(!err.contains("no-model"), "{err}");
    }

    #[test]
    fn selects_default_overlay_or_core_files_and_validates_explicit_modules() {
        let temp = TempDir::new("select-files");
        let root = temp.path();
        write_file(root, "alloy/core.md", "core\n");
        write_file(root, "alloy/nested/keep.md", "nested\n");
        write_file(
            root,
            "openspec/changes/demo/model/core.md",
            "overlay core\n",
        );
        write_file(
            root,
            "openspec/changes/demo/model/extra.md",
            "overlay extra\n",
        );

        let core = stage_target(root, &Target::Core).unwrap();
        assert_eq!(
            select_staged_files(&core, &[]).unwrap(),
            vec![
                PathBuf::from("alloy/core.md"),
                PathBuf::from("alloy/nested/keep.md")
            ]
        );
        assert_eq!(
            select_staged_files(&core, &["core.md".to_string()]).unwrap(),
            vec![PathBuf::from("alloy/core.md")]
        );

        let change = stage_target(root, &Target::Change("demo".to_string())).unwrap();
        assert_eq!(
            select_staged_files(&change, &[]).unwrap(),
            vec![
                PathBuf::from("alloy/core.md"),
                PathBuf::from("alloy/extra.md")
            ]
        );
        assert_eq!(
            select_staged_files(
                &change,
                &["extra.md".to_string(), "nested/keep.md".to_string()]
            )
            .unwrap(),
            vec![
                PathBuf::from("alloy/extra.md"),
                PathBuf::from("alloy/nested/keep.md")
            ]
        );

        let unknown = select_staged_files(&change, &["missing.md".to_string()]).unwrap_err();
        assert!(
            unknown.contains("unknown staged module 'missing.md'"),
            "{unknown}"
        );
        assert!(unknown.contains("available staged modules:"), "{unknown}");
        assert!(unknown.contains("alloy/core.md"), "{unknown}");

        for invalid in ["../core.md", "/abs.md", "plain.als", ""] {
            let err = select_staged_files(&change, &[invalid.to_string()]).unwrap_err();
            assert!(err.contains("invalid model path"), "{invalid}: {err}");
            assert!(
                err.contains("available staged modules:"),
                "{invalid}: {err}"
            );
        }
    }
}
