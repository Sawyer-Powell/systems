use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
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
            "alloy-model-check-it-{name}-{}-{nanos}-{counter}",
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

fn fixtures_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures")
}

fn write_file(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, content).unwrap();
}

fn copy_dir(source: &Path, dest: &Path) {
    fs::create_dir_all(dest).unwrap();
    for entry in fs::read_dir(source).unwrap() {
        let entry = entry.unwrap();
        let source_path = entry.path();
        let dest_path = dest.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy_dir(&source_path, &dest_path);
        } else {
            fs::copy(&source_path, &dest_path).unwrap();
        }
    }
}

fn copy_fixture(name: &str) -> TempDir {
    let temp = TempDir::new(name);
    copy_dir(&fixtures_root().join(name), temp.path());
    temp
}

fn make_executable_script(path: &Path, body: &str) {
    fs::write(path, format!("#!/bin/sh\n{body}")).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = fs::metadata(path).unwrap().permissions();
        perms.set_mode(0o755);
        fs::set_permissions(path, perms).unwrap();
    }
}

fn fake_alloy(temp: &TempDir) -> PathBuf {
    let path = temp.path().join("fake-alloy6");
    make_executable_script(
        &path,
        r#"if [ "$1" = "version" ]; then
  if [ -n "${FAKE_ALLOY_VERSION:-}" ]; then
    echo "$FAKE_ALLOY_VERSION"
  else
    echo "6.2.0"
  fi
  exit 0
fi
if [ "$1" = "exec" ]; then
  if [ -n "${FAKE_ALLOY_LOG:-}" ]; then
    printf '%s|%s\n' "$PWD" "$*" >> "$FAKE_ALLOY_LOG"
  fi
  printf 'fake stdout: %s\n' "$*"
  printf 'fake stderr: %s\n' "$*" >&2
  exit "${FAKE_ALLOY_EXIT:-0}"
fi
if [ "$1" = "gui" ]; then
  if [ -n "${FAKE_ALLOY_LOG:-}" ]; then
    printf '%s|%s\n' "$PWD" "$*" >> "$FAKE_ALLOY_LOG"
  fi
  printf 'fake gui stdout: %s\n' "$*"
  printf 'fake gui stderr: %s\n' "$*" >&2
  exit "${FAKE_ALLOY_EXIT:-0}"
fi
exit 0
"#,
    );
    path
}

fn run_cli(root: &Path, alloy: &Path, envs: &[(&str, &str)]) -> Output {
    run_check_cli(root, alloy, None, envs)
}

fn run_check_cli(root: &Path, alloy: &Path, target: Option<&str>, envs: &[(&str, &str)]) -> Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_alloy-model-check"));
    command.arg("model").arg("check");
    if let Some(target) = target {
        command.arg(target);
    }
    command.arg("--root").arg(root).env("ALLOY_BIN", alloy);
    for (key, value) in envs {
        command.env(key, value);
    }
    command.output().unwrap()
}

fn run_gui_cli(root: &Path, alloy: &Path, args: &[&str], envs: &[(&str, &str)]) -> Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_alloy-model-check"));
    command
        .arg("model")
        .arg("gui")
        .args(args)
        .current_dir(root)
        .env("ALLOY_BIN", alloy);
    for (key, value) in envs {
        command.env(key, value);
    }
    command.output().unwrap()
}

fn combined(output: &Output) -> String {
    format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    )
}

fn find_actual_alloy() -> Option<PathBuf> {
    if let Some(bin) = env::var_os("ALLOY_BIN") {
        let path = PathBuf::from(bin);
        if !path.as_os_str().is_empty() && path.is_file() {
            return Some(path);
        }
    }
    let paths = env::var_os("PATH")?;
    env::split_paths(&paths)
        .map(|dir| dir.join("alloy6"))
        .find(|path| path.is_file())
}

fn run_actual_fixture(name: &str) -> Option<(TempDir, Output)> {
    let alloy = find_actual_alloy()?;
    let workspace = copy_fixture(name);
    let output = run_cli(workspace.path(), &alloy, &[]);
    Some((workspace, output))
}

#[test]
fn fake_alloy_runs_every_staged_markdown_file_from_staging_root() {
    let workspace = TempDir::new("fake-workspace");
    let root = workspace.path();
    let script_dir = TempDir::new("fake-script");
    let alloy = fake_alloy(&script_dir);
    let log = script_dir.path().join("exec.log");

    write_file(
        root,
        "alloy/core.md",
        "```alloy\nmodule alloy/core\nsig A {}\n```\n",
    );
    write_file(
        root,
        "alloy/extra.md",
        "```alloy\nmodule alloy/extra\nsig B {}\n```\n",
    );
    write_file(
        root,
        "openspec/changes/demo/model/core.md",
        "```alloy\nmodule alloy/core\nsig C {}\n```\n",
    );
    write_file(
        root,
        "openspec/changes/demo/model/added.md",
        "```alloy\nmodule alloy/added\nsig D {}\n```\n",
    );

    let output = run_cli(root, &alloy, &[("FAKE_ALLOY_LOG", log.to_str().unwrap())]);
    assert!(output.status.success(), "{}", combined(&output));
    let text = combined(&output);
    assert!(text.contains("==> core"), "{text}");
    assert!(text.contains("core: ok"), "{text}");
    assert!(text.contains("==> change:demo"), "{text}");
    assert!(text.contains("change:demo: ok"), "{text}");
    assert!(text.contains("fake stdout:"), "{text}");
    assert!(text.contains("fake stderr:"), "{text}");

    let log_text = fs::read_to_string(&log).unwrap();
    let lines: Vec<&str> = log_text.lines().collect();
    assert_eq!(lines.len(), 5, "{log_text}");
    let canonical_root = root.canonicalize().unwrap();
    let core_prefix = format!("{}|", canonical_root.join(".alloy-check/core").display());
    let demo_prefix = format!("{}|", canonical_root.join(".alloy-check/demo").display());
    let core_lines: Vec<_> = lines
        .iter()
        .filter(|line| line.starts_with(&core_prefix))
        .collect();
    let demo_lines: Vec<_> = lines
        .iter()
        .filter(|line| line.starts_with(&demo_prefix))
        .collect();
    assert_eq!(core_lines.len(), 2, "{log_text}");
    assert_eq!(demo_lines.len(), 3, "{log_text}");
    assert!(core_lines.iter().any(|line| line.contains("alloy/core.md")));
    assert!(core_lines
        .iter()
        .any(|line| line.contains("alloy/extra.md")));
    assert!(demo_lines
        .iter()
        .any(|line| line.contains("alloy/added.md")));
    assert!(demo_lines.iter().any(|line| line.contains("alloy/core.md")));
    for line in &lines {
        assert!(line.contains("exec -f -t text -o "), "{line}");
        assert!(line.contains("/.alloy-output/"), "{line}");
    }
}

#[test]
fn fake_alloy_checks_only_selected_change_or_core_target() {
    let workspace = TempDir::new("selected-workspace");
    let root = workspace.path();
    let script_dir = TempDir::new("selected-script");
    let alloy = fake_alloy(&script_dir);
    let log = script_dir.path().join("exec.log");
    let log_path = log.to_str().unwrap();

    write_file(
        root,
        "alloy/core.md",
        "```alloy\nmodule alloy/core\nsig A {}\n```\n",
    );
    write_file(
        root,
        "alloy/extra.md",
        "```alloy\nmodule alloy/extra\nsig B {}\n```\n",
    );
    write_file(
        root,
        "openspec/changes/demo/model/core.md",
        "```alloy\nmodule alloy/core\nsig C {}\n```\n",
    );
    write_file(
        root,
        "openspec/changes/demo/model/added.md",
        "```alloy\nmodule alloy/added\nsig D {}\n```\n",
    );
    write_file(
        root,
        "openspec/changes/other/model/other.md",
        "```alloy\nmodule alloy/other\nsig E {}\n```\n",
    );

    let demo = run_check_cli(root, &alloy, Some("demo"), &[("FAKE_ALLOY_LOG", log_path)]);
    assert!(demo.status.success(), "{}", combined(&demo));
    let demo_text = combined(&demo);
    assert!(demo_text.contains("==> change:demo"), "{demo_text}");
    assert!(demo_text.contains("change:demo: ok"), "{demo_text}");
    assert!(!demo_text.contains("==> core"), "{demo_text}");
    assert!(!demo_text.contains("other"), "{demo_text}");

    let canonical_root = root.canonicalize().unwrap();
    let demo_prefix = format!("{}|", canonical_root.join(".alloy-check/demo").display());
    let log_text = fs::read_to_string(&log).unwrap();
    let demo_lines: Vec<&str> = log_text.lines().collect();
    assert_eq!(demo_lines.len(), 3, "{log_text}");
    assert!(demo_lines.iter().all(|line| line.starts_with(&demo_prefix)));
    assert!(demo_lines.iter().any(|line| line.contains("alloy/core.md")));
    assert!(demo_lines
        .iter()
        .any(|line| line.contains("alloy/extra.md")));
    assert!(demo_lines
        .iter()
        .any(|line| line.contains("alloy/added.md")));
    assert!(!log_text.contains("other.md"), "{log_text}");

    fs::remove_file(&log).unwrap();
    let core = run_check_cli(root, &alloy, Some("core"), &[("FAKE_ALLOY_LOG", log_path)]);
    assert!(core.status.success(), "{}", combined(&core));
    let core_text = combined(&core);
    assert!(core_text.contains("==> core"), "{core_text}");
    assert!(core_text.contains("core: ok"), "{core_text}");
    assert!(!core_text.contains("change:demo"), "{core_text}");
    assert!(!core_text.contains("other"), "{core_text}");

    let core_prefix = format!("{}|", canonical_root.join(".alloy-check/core").display());
    let log_text = fs::read_to_string(&log).unwrap();
    let core_lines: Vec<&str> = log_text.lines().collect();
    assert_eq!(core_lines.len(), 2, "{log_text}");
    assert!(core_lines.iter().all(|line| line.starts_with(&core_prefix)));
    assert!(!log_text.contains("alloy/added.md"), "{log_text}");
}

#[test]
fn fake_alloy_unknown_check_target_fails_listing_valid_targets() {
    let workspace = TempDir::new("unknown-target-workspace");
    let root = workspace.path();
    let script_dir = TempDir::new("unknown-target-script");
    let alloy = fake_alloy(&script_dir);
    let log = script_dir.path().join("exec.log");

    write_file(root, "alloy/core.md", "core\n");
    write_file(root, "openspec/changes/demo/model/core.md", "overlay\n");

    let output = run_check_cli(
        root,
        &alloy,
        Some("missing"),
        &[("FAKE_ALLOY_LOG", log.to_str().unwrap())],
    );
    assert!(!output.status.success());
    let text = combined(&output);
    assert!(text.contains("unknown target 'missing'"), "{text}");
    assert!(text.contains("valid targets:"), "{text}");
    assert!(text.contains("core") && text.contains("demo"), "{text}");
    assert!(!text.contains("==> core"), "{text}");
    assert!(!log.exists());
}

#[test]
fn fake_alloy_nonzero_exit_relays_output_and_fails_target() {
    let workspace = TempDir::new("fake-fail-workspace");
    write_file(
        workspace.path(),
        "alloy/core.md",
        "```alloy\nmodule alloy/core\nsig A {}\n```\n",
    );
    let script_dir = TempDir::new("fake-fail-script");
    let alloy = fake_alloy(&script_dir);

    let output = run_cli(workspace.path(), &alloy, &[("FAKE_ALLOY_EXIT", "1")]);
    assert!(!output.status.success());
    let text = combined(&output);
    assert!(text.contains("fake stdout:"), "{text}");
    assert!(text.contains("fake stderr:"), "{text}");
    assert!(text.contains("core: failed"), "{text}");
    assert!(text.contains("failed targets: core"), "{text}");
}

#[test]
fn fake_alloy_gui_records_cwd_and_selected_files_from_staging_root() {
    let workspace = TempDir::new("gui-workspace");
    let root = workspace.path();
    let script_dir = TempDir::new("gui-script");
    let alloy = fake_alloy(&script_dir);
    let log = script_dir.path().join("gui.log");

    write_file(
        root,
        "alloy/core.md",
        "```alloy\nmodule alloy/core\nsig A {}\n```\n",
    );
    write_file(
        root,
        "alloy/nested/keep.md",
        "```alloy\nmodule alloy/nested/keep\nsig B {}\n```\n",
    );
    write_file(
        root,
        "openspec/changes/demo/model/core.md",
        "```alloy\nmodule alloy/core\nsig C {}\n```\n",
    );
    write_file(
        root,
        "openspec/changes/demo/model/extra.md",
        "```alloy\nmodule alloy/extra\nsig D {}\n```\n",
    );

    let log_path = log.to_str().unwrap();
    let core = run_gui_cli(root, &alloy, &["core"], &[("FAKE_ALLOY_LOG", log_path)]);
    assert!(core.status.success(), "{}", combined(&core));
    let core_text = combined(&core);
    assert!(core_text.contains("fake gui stdout:"), "{core_text}");
    assert!(core_text.contains("fake gui stderr:"), "{core_text}");

    let mut log_text = fs::read_to_string(&log).unwrap();
    let canonical_root = root.canonicalize().unwrap();
    let core_line = format!(
        "{}|gui alloy/core.md alloy/nested/keep.md",
        canonical_root.join(".alloy-check/core").display()
    );
    assert_eq!(log_text.trim(), core_line);

    let demo = run_gui_cli(root, &alloy, &["demo"], &[("FAKE_ALLOY_LOG", log_path)]);
    assert!(demo.status.success(), "{}", combined(&demo));
    log_text = fs::read_to_string(&log).unwrap();
    let demo_line = format!(
        "{}|gui alloy/core.md alloy/extra.md",
        canonical_root.join(".alloy-check/demo").display()
    );
    assert_eq!(log_text.trim(), format!("{core_line}\n{demo_line}"));

    fs::remove_file(&log).unwrap();
    let explicit = run_gui_cli(
        root,
        &alloy,
        &["demo", "extra.md", "nested/keep.md"],
        &[("FAKE_ALLOY_LOG", log_path)],
    );
    assert!(explicit.status.success(), "{}", combined(&explicit));
    log_text = fs::read_to_string(&log).unwrap();
    let explicit_line = format!(
        "{}|gui alloy/extra.md alloy/nested/keep.md",
        canonical_root.join(".alloy-check/demo").display()
    );
    assert_eq!(log_text.trim(), explicit_line);
}

#[test]
fn fake_alloy_gui_failure_is_relayed_nonzero() {
    let workspace = TempDir::new("gui-fail-workspace");
    let root = workspace.path();
    let script_dir = TempDir::new("gui-fail-script");
    let alloy = fake_alloy(&script_dir);
    write_file(
        root,
        "alloy/core.md",
        "```alloy\nmodule alloy/core\nsig A {}\n```\n",
    );

    let output = run_gui_cli(root, &alloy, &["core"], &[("FAKE_ALLOY_EXIT", "7")]);
    assert!(!output.status.success());
    assert_eq!(output.status.code(), Some(1));
    let text = combined(&output);
    assert!(text.contains("fake gui stdout:"), "{text}");
    assert!(text.contains("fake gui stderr:"), "{text}");
    assert!(text.contains("model gui failed"), "{text}");
    assert!(text.contains("Alloy GUI failed"), "{text}");
    assert!(text.contains("exit status: 7"), "{text}");
}

#[test]
fn gui_invalid_target_and_file_fail_with_choices_before_launching() {
    let workspace = TempDir::new("gui-invalid-workspace");
    let root = workspace.path();
    let script_dir = TempDir::new("gui-invalid-script");
    let alloy = fake_alloy(&script_dir);
    let log = script_dir.path().join("gui.log");
    write_file(root, "alloy/core.md", "core\n");
    write_file(root, "openspec/changes/demo/model/core.md", "overlay\n");

    let bad_target = run_gui_cli(
        root,
        &alloy,
        &["missing"],
        &[("FAKE_ALLOY_LOG", log.to_str().unwrap())],
    );
    assert!(!bad_target.status.success());
    let text = combined(&bad_target);
    assert!(text.contains("unknown target 'missing'"), "{text}");
    assert!(text.contains("valid targets:"), "{text}");
    assert!(text.contains("core") && text.contains("demo"), "{text}");
    assert!(!log.exists());

    let bad_file = run_gui_cli(
        root,
        &alloy,
        &["demo", "missing.md"],
        &[("FAKE_ALLOY_LOG", log.to_str().unwrap())],
    );
    assert!(!bad_file.status.success());
    let text = combined(&bad_file);
    assert!(
        text.contains("unknown staged module 'missing.md'"),
        "{text}"
    );
    assert!(text.contains("available staged modules:"), "{text}");
    assert!(text.contains("alloy/core.md"), "{text}");
    assert!(!log.exists());
}

#[test]
fn missing_alloy_binary_and_version_mismatch_fail_clearly() {
    let workspace = TempDir::new("toolchain-workspace");
    write_file(
        workspace.path(),
        "alloy/core.md",
        "```alloy\nmodule alloy/core\nsig A {}\n```\n",
    );

    let missing = run_cli(workspace.path(), Path::new("/nonexistent"), &[]);
    assert!(!missing.status.success());
    let text = combined(&missing);
    assert!(text.contains("ALLOY_BIN"), "{text}");
    assert!(text.contains("/nonexistent"), "{text}");
    assert!(!text.contains("==> core"), "{text}");

    let script_dir = TempDir::new("version-mismatch");
    let alloy = fake_alloy(&script_dir);
    let log = script_dir.path().join("exec.log");
    let mismatch = run_cli(
        workspace.path(),
        &alloy,
        &[
            ("FAKE_ALLOY_VERSION", "6.1.0"),
            ("FAKE_ALLOY_LOG", log.to_str().unwrap()),
        ],
    );
    assert!(!mismatch.status.success());
    let text = combined(&mismatch);
    assert!(text.contains("6.2.0"), "{text}");
    assert!(text.contains("6.1.0"), "{text}");
    assert!(!log.exists(), "version mismatch must not execute targets");
}

#[test]
fn als_only_change_target_is_rejected_before_alloy_runs() {
    let workspace = copy_fixture("als-only");
    let script_dir = TempDir::new("als-reject-script");
    let alloy = fake_alloy(&script_dir);
    let log = script_dir.path().join("exec.log");

    let output = run_cli(
        workspace.path(),
        &alloy,
        &[("FAKE_ALLOY_LOG", log.to_str().unwrap())],
    );
    assert!(!output.status.success());
    let text = combined(&output);
    assert!(text.contains("change:legacy: failed"), "{text}");
    assert!(text.contains("legacy.als"), "{text}");
    assert!(text.contains("rejected non-.md"), "{text}");
    let log_text = fs::read_to_string(&log).unwrap_or_default();
    let lines: Vec<&str> = log_text.lines().collect();
    assert_eq!(lines.len(), 1, "{log_text}");
    assert!(lines[0].contains("alloy/core.md"), "{log_text}");
}

#[test]
fn actual_alloy_smoke_fixture_passes_core_and_overlay() {
    let Some((_workspace, output)) = run_actual_fixture("smoke") else {
        eprintln!("skipping actual Alloy smoke test: alloy6 not found");
        return;
    };
    let text = combined(&output);
    assert!(output.status.success(), "{text}");
    assert!(text.contains("==> core"), "{text}");
    assert!(text.contains("core: ok"), "{text}");
    assert!(text.contains("==> change:overlay"), "{text}");
    assert!(text.contains("change:overlay: ok"), "{text}");
    assert!(text.contains("model check: all targets passed"), "{text}");
}

#[test]
fn actual_alloy_expected_expectation_mismatch_fails() {
    let Some((_workspace, output)) = run_actual_fixture("expect-mismatch") else {
        eprintln!("skipping actual Alloy mismatch test: alloy6 not found");
        return;
    };
    assert!(!output.status.success());
    let text = combined(&output);
    assert!(text.contains("core: failed"), "{text}");
    assert!(text.contains("expect"), "{text}");
}

#[test]
fn actual_alloy_parse_error_is_relayed() {
    let Some((_workspace, output)) = run_actual_fixture("parse-error") else {
        eprintln!("skipping actual Alloy parse test: alloy6 not found");
        return;
    };
    assert!(!output.status.success());
    let text = combined(&output);
    assert!(text.contains("core: failed"), "{text}");
    assert!(
        text.to_lowercase().contains("syntax error"),
        "diagnostics not relayed: {text}"
    );
}

#[test]
fn actual_alloy_pure_module_uses_default_behavior() {
    let Some((_workspace, output)) = run_actual_fixture("pure") else {
        eprintln!("skipping actual Alloy pure module test: alloy6 not found");
        return;
    };
    let text = combined(&output);
    assert!(output.status.success(), "{text}");
    assert!(text.contains("core: ok"), "{text}");
}
