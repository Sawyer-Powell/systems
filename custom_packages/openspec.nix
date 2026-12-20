{ pkgs }:

# nixpkgs' openspec recipe is pinned to 2.2.0; override it to the 2.4.1 release
# that generated the skills vendored in .agents/skills. Keep the same pnpm
# build recipe from nixpkgs and only update version/source/dependency hashes.
let
  version = "2.4.1";
  src = pkgs.fetchFromGitHub {
    owner = "Fission-AI";
    repo = "OpenSpec";
    tag = "v${version}";
    hash = "sha256-49CxxtsfSjxFrMl/9nCf4aXH/5I7PgTX8/2odLGDKmE=";
  };
in
pkgs.openspec.overrideAttrs (_finalAttrs: _oldAttrs: {
  inherit version src;

  pnpmDeps = pkgs.fetchPnpmDeps {
    pname = "openspec";
    inherit version src;
    pnpm = pkgs.pnpm_10;
    fetcherVersion = 3;
    hash = "sha256-wJvekAALhgVkZlWOGVIQER3lgAEeOUE4wTilCpoDS5E=";
  };

  # Disable telemetry/update checks during completion generation so the build
  # stays fully offline and deterministic.
  postInstall = pkgs.lib.optionalString
    (pkgs.stdenvNoCC.buildPlatform.canExecute pkgs.stdenvNoCC.hostPlatform)
    ''
      export OPENSPEC_TELEMETRY=0
      completions=$(mktemp -d)
      for shell in bash fish zsh; do
        $out/bin/openspec completion generate "$shell" > "$completions/openspec.$shell"
      done
      installShellCompletion --cmd openspec \
        --bash "$completions/openspec.bash" \
        --fish "$completions/openspec.fish" \
        --zsh "$completions/openspec.zsh"
    '';
})
