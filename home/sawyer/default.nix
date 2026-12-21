{ config, pkgs, lib, inputs, username, userHome, dotfilesDir, isPersonal, systemConfigName ? "", ... }:

let
  opSshSignDarwin = pkgs.writeShellScriptBin "op-ssh-sign" ''
    exec /Applications/1Password.app/Contents/MacOS/op-ssh-sign "$@"
  '';
  sshAgentSocket = if pkgs.stdenv.isDarwin then
    "$HOME/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock"
  else
    "$HOME/.1password/agent.sock";

in
{
  imports = lib.optionals isPersonal [
    ./secrets.nix
  ];

  home.username = username;
  home.homeDirectory = userHome;
  # Nixpkgs tracks unstable (27.05) while Home Manager master still reports the
  # previous stable release; the release-check warning is expected here.
  home.enableNixpkgsReleaseCheck = false;

  # ── Packages shared across Linux/macOS where available ─
  home.packages = with pkgs; [
    zellij
    dtach # PTY holder for attachable pi agents (extensions/agents)
    nodejs_24 # LTS: native TypeScript and node:sqlite for central pi agents
    btop
    ripgrep
    fd
    jq
    gh
    git
    openssh
    inputs.self.packages.${pkgs.stdenv.hostPlatform.system}.mont
    inputs.self.packages.${pkgs.stdenv.hostPlatform.system}.openspec
    just
    inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.pi
    jjui
    jujutsu
    tuicr
    uv
    neovim
    tree-sitter
    (writeShellApplication {
      name = "jjc";
      runtimeInputs = [ findutils gawk jujutsu ];
      text = builtins.readFile ../../dotfiles/scripts/jjc;
    })

    # Rust development: a Nix-pinned stable toolchain and fast, project-local
    # workflows. Keep this here (rather than rustup) so every Home Manager host
    # receives compatible compiler, language-server, and editor tooling.
    cargo
    rustc
    rustfmt
    clippy
    rust-analyzer
    basedpyright
    gopls
    clang-tools
    typescript-language-server
    ruff
    svelte-language-server
    cargo-nextest
    bacon
    cargo-watch
    cargo-edit
    cargo-expand
    cargo-audit
    cargo-deny
    cargo-outdated
    cargo-machete
    cargo-insta

    # Generic native build tooling for editor plugins and local development.
    gnumake
    pkg-config
    cmake
    ninja

    zsh
  ] ++ lib.optionals (!pkgs.stdenv.isDarwin) [
    # macOS uses the first-party OpenCode v2 beta from Homebrew.
    # Keep the stable nixpkgs package for the NixOS hosts.
    opencode
  ] ++ lib.optionals isPersonal [
    _1password-cli
  ] ++ lib.optionals (isPersonal && pkgs.stdenv.isDarwin) [
    opSshSignDarwin
  ] ++ lib.optionals pkgs.stdenv.isLinux [
    gcc
    firefox
  ];

  # ── SSH / signing identity ─────────────────────────
  # 1Password is the source of truth for private SSH keys. The same SSH key is
  # used for Git commit/tag signing via 1Password's op-ssh-sign helper.
  home.sessionVariables = {
    EDITOR = "nvim";
    VISUAL = "nvim";
    PI_AGENTS_NODE = "${pkgs.nodejs_24}/bin/node";
    OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS = "true";
  } // lib.optionalAttrs isPersonal {
    # Preserve an agent forwarded into this session (e.g. from the laptop over
    # SSH); only fall back to the local 1Password agent when none is present.
    SSH_AUTH_SOCK = "\${SSH_AUTH_SOCK:-${sshAgentSocket}}";
  };

  programs.ssh = {
    enable = true;
    enableDefaultConfig = false;
    settings = {
      "*" = {
        KexAlgorithms = lib.concatStringsSep "," [
          "mlkem768x25519-sha256"
          "sntrup761x25519-sha512"
          "sntrup761x25519-sha512@openssh.com"
          "ecdh-sha2-nistp384"
          "ecdh-sha2-nistp521"
          "diffie-hellman-group16-sha512"
          "diffie-hellman-group18-sha512"
          "curve25519-sha256"
        ];
        HostKeyAlgorithms = lib.concatStringsSep "," (
          lib.optionals pkgs.stdenv.isLinux [
            "ssh-mldsa44-ed25519-cert"
            "ssh-mldsa44-ed25519"
          ]
          ++ [
            "rsa-sha2-512-cert-v01@openssh.com"
            "rsa-sha2-512"
            "ecdsa-sha2-nistp384-cert-v01@openssh.com"
            "ecdsa-sha2-nistp384"
            "ecdsa-sha2-nistp521-cert-v01@openssh.com"
            "ecdsa-sha2-nistp521"
            "rsa-sha2-256-cert-v01@openssh.com"
            "rsa-sha2-256"
            "ssh-ed25519-cert-v01@openssh.com"
            "ssh-ed25519"
          ]
        );
      } // lib.optionalAttrs isPersonal {
        IdentityAgent = if pkgs.stdenv.isDarwin then
          ''"${userHome}/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock"''
        else
          "~/.1password/agent.sock";
      };
    } // lib.optionalAttrs (isPersonal && pkgs.stdenv.isLinux) {
      # Couchtop must be able to push to GitHub headlessly (without an unlocked
      # 1Password app or a connected laptop). Use its existing unencrypted
      # ~/.ssh/id_ed25519 key directly, bypassing the 1Password agent.
      "github.com" = {
        IdentityAgent = "none";
        IdentitiesOnly = true;
        IdentityFile = "~/.ssh/id_ed25519";
      };
    };
  };

  # Let the 1Password SSH agent offer keys from the Personal vault. The private
  # keys themselves stay in 1Password, not in this repository or ~/.ssh.
  xdg.configFile."1Password/ssh/agent.toml" = lib.mkIf isPersonal {
    text = ''
      [[ssh-keys]]
      vault = "Personal"
    '';
  };

  # ── Git ─────────────────────────────────────────────
  programs.git = {
    enable = true;
    settings = {
      init.defaultBranch = "main";
      pull.rebase = true;
      push.autoSetupRemote = true;
    } // lib.optionalAttrs isPersonal {
      user.name = "Sawyer Powell";
      user.email = "sawyerhpowell@gmail.com";

      # Use the shared 1Password SSH agent for GitHub transport as well as
      # commit signing. Authenticate `gh` locally with SSH; its OAuth token is
      # stored by the GitHub CLI, never in this Nix configuration.
      url."git@github.com:".insteadOf = "https://github.com/";

      gpg.format = "ssh";
      gpg.ssh.program = if pkgs.stdenv.isDarwin then
        "/Applications/1Password.app/Contents/MacOS/op-ssh-sign"
      else
        "op-ssh-sign";
      user.signingkey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIF1AbbXZzfx3O4xtwBzMSGetMEy9AfLRHwdN339qE2gq id_ed25519";
      commit.gpgsign = true;
      tag.gpgsign = true;
    };
  };

  # The checked-in Jujutsu config contains personal identity and signing
  # settings, so work machines intentionally leave jj configuration unmanaged.
  xdg.configFile."jj/config.toml" = lib.mkIf isPersonal {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/jj/config.toml";
    force = true;
  };

  # ── Shells ──────────────────────────────────────────
  programs.bash = {
    enable = true;
    initExtra = lib.optionalString isPersonal ''
      # 1Password owns SSH keys and Git SSH signing on personal machines.
      export SSH_AUTH_SOCK="''${SSH_AUTH_SOCK:-${sshAgentSocket}}"
      source "$HOME/.config/shell/secrets.sh"
    '' + ''
      export EDITOR=nvim
      export VISUAL=nvim
      export OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS=true
      alias vim=nvim
      alias vi=nvim
      export PI_AGENTS_NODE="${pkgs.nodejs_24}/bin/node"
    '';
  };

  home.file.".zshrc" = {
    force = true;
    text = lib.optionalString isPersonal ''
      # 1Password owns SSH keys and Git SSH signing on personal machines.
      export SSH_AUTH_SOCK="''${SSH_AUTH_SOCK:-${sshAgentSocket}}"
      source "$HOME/.config/shell/secrets.sh"
    '' + ''
      export EDITOR=nvim
      export VISUAL=nvim
      export OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS=true
      alias vim=nvim
      alias vi=nvim
      export PI_AGENTS_NODE="${pkgs.nodejs_24}/bin/node"
      eval "$(direnv hook zsh)"
    '';
  };

  # ── Shared dotfiles ─────────────────────────────────
  xdg.configFile."eca/config.json" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/eca/config.json";
    force = true;
  };

  xdg.configFile."eca/agent-overrides.json" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/eca/agent-overrides.json";
    force = true;
  };

  xdg.configFile."eca/agents" = {
    source = inputs.agents + "/adapters/opencode/agents";
    force = true;
  };

  home.file.".agents/skills" = {
    source = inputs.agents + "/skills";
    force = true;
  };

  xdg.configFile."nvim" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/nvim";
    force = true;
  };

  home.file.".emacs.d/init.el" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/emacs/init.el";
    force = true;
  };

  home.file.".emacs.d/logo.png" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/emacs/logo.png";
    force = true;
  };

  xdg.configFile."zellij" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/zellij";
    force = true;
  };

  xdg.configFile."ghostty" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/ghostty";
    force = true;
  };

  xdg.configFile."opencode/cli.json" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/opencode/cli.json";
    force = true;
  };

  xdg.configFile."opencode/opencode.jsonc" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/opencode/opencode.jsonc";
    force = true;
  };

  xdg.configFile."opencode/AGENTS.md" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/opencode/AGENTS.md";
    force = true;
  };

  xdg.configFile."opencode/agents" = {
    source = inputs.agents + "/adapters/opencode/agents";
    force = true;
  };

  xdg.configFile."opencode/themes/gruvbox-dark-hard.json" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/opencode/themes/gruvbox-dark-hard.json";
    force = true;
  };

  xdg.configFile."zed/settings.json" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/zed/settings.json";
    force = true;
  };

  xdg.configFile."zed/keymap.json" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/zed/keymap.json";
    force = true;
  };

  xdg.configFile."zed/tasks.json" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/zed/tasks.json";
    force = true;
  };

  # ── Pi ──────────────────────────────────────────────
  # Only config is tracked; auth.json, models-store.json, sessions/, install/
  # and bin/ stay untracked runtime state.
  home.file.".pi/agent/settings.json" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/pi/settings.json";
    force = true;
  };

  home.file.".pi/agent/APPEND_SYSTEM.md" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/pi/APPEND_SYSTEM.md";
    force = true;
  };

  # Work MCP servers (Linear, Notion, Datadog, Plenful) only exist on the work
  # laptop; personal hosts get the shared Exa/Radius config.
  home.file.".pi/agent/mcp.json" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/pi/${
      if isPersonal then "mcp.json" else "mcp.work.json"
    }";
    force = true;
  };

  home.file.".pi/agent/models.json" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/pi/models.json";
    force = true;
  };

  home.file.".pi/agent/pi-live-voice.json" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/pi/pi-live-voice.json";
    force = true;
  };

  home.file.".pi/agent/agents" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/pi/agents";
    force = true;
  };

  home.file.".pi/agent/extensions" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/pi/extensions";
    force = true;
  };

  home.file.".pi/agent/themes" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/pi/themes";
    force = true;
  };

  # Inkling-2 hot/cold proxy on :8090: ie-serve starts on first request,
  # stops after 15 min idle (0 VRAM while cold).
  systemd.user.services.inkling-hotcold = lib.mkIf (pkgs.stdenv.isLinux && systemConfigName == "couchtop") {
    Unit = {
      Description = "Inkling-2 on-demand proxy (hot/cold ie-serve)";
      After = [ "graphical-session.target" ];
    };
    Service = {
      ExecStart = "${pkgs.python3}/bin/python3 %h/local-llm/inkling-hotcold/proxy.py";
      Environment = [
        "IDLE_S=900"
        "PATH=${lib.makeBinPath [ pkgs.bash pkgs.coreutils ]}"
      ];
      Restart = "on-failure";
      RestartSec = 5;
      KillMode = "control-group";
      TimeoutStopSec = 60;
    };
    Install.WantedBy = [ "default.target" ];
  };

  # Pi Web UI + Scheduler + Web Push daemon on 127.0.0.1:3080
  # Wrapped over HTTPS via Tailscale Serve (`https://couchtop.elver-ray.ts.net:8443`)
  # and exposed on the tailnet via `http://go/pi`.
  systemd.user.services.pi-web = lib.mkIf (pkgs.stdenv.isLinux && systemConfigName == "couchtop") {
    Unit = {
      Description = "Pi Web UI, RPC session manager, scheduler, and Web Push daemon";
      After = [ "network-online.target" ];
    };
    Service = {
      WorkingDirectory = "${userHome}/nixos-config/pi-web";
      ExecStart = "${pkgs.nodejs_24}/bin/node ${userHome}/nixos-config/pi-web/server/index.ts";
      # OPENROUTER_API_KEY and EXA_API_KEY live in user-owned 0600 files (never in
      # the repo or the store); secrets are read at service start, not at build time.
      # The exa file is optional ("-" prefix) so a missing file doesn't block startup.
      EnvironmentFile = [
        "%h/.config/pi/openrouter-api.env"
        "-%h/.config/pi/exa-api.env"
      ];
      Environment = [
        "PI_WEB_HOST=127.0.0.1"
        "PI_WEB_PORT=3080"
        "PI_WEB_PI_BIN=${inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.pi}/bin/pi"
        "PI_AGENTS_NODE=${pkgs.nodejs_24}/bin/node"
        "PATH=${lib.makeBinPath [ pkgs.nodejs_24 pkgs.bash pkgs.coreutils pkgs.git pkgs.ripgrep pkgs.fd pkgs.jq pkgs.dtach inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.pi ]}:/etc/profiles/per-user/${username}/bin:/run/current-system/sw/bin"
      ];
      Restart = "on-failure";
      RestartSec = 5;
      # Give in-flight agent turns time to drain (PI_WEB_DRAIN_MS, default 45s) before SIGKILL.
      TimeoutStopSec = 60;
    };
    Install.WantedBy = [ "default.target" ];
  };

  # Let Home Manager manage itself.
  programs.home-manager.enable = true;

  home.stateVersion = "25.11";
}
