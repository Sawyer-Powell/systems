{ config, pkgs, lib, inputs, dotfilesDir, ... }:

let
  legacyJava8 = import ../../custom_packages/temurin8-legacy.nix { inherit pkgs; };
  prismLauncher = pkgs.prismlauncher.override {
    jdks = with pkgs; [
      legacyJava8
      jdk25
      jdk21
      jdk17
      jdk8
    ];
  };
  # Focus the Pi Voice window if open, otherwise open it in a new Firefox
  # window and float/resize it in the top-right of the focused output.
  # (Niri window-rule title matches run at map time, before Firefox sets the
  # page title, so the toggle script applies the layout via niri IPC.)
  piVoiceToggle = pkgs.writeShellScript "pi-voice-toggle" ''
    set -eu
    jq="${pkgs.jq}/bin/jq"
    url="''${PI_VOICE_URL:-http://localhost:3080/voice}"
    find_window() {
      niri msg --json windows 2>/dev/null         | "$jq" -r 'first(.[] | select((.title // "") | test("^Pi Voice")) | .id) // empty' 2>/dev/null         || true
    }
    window_id="$(find_window)"
    if [ -n "$window_id" ]; then
      niri msg action focus-window --id "$window_id" >/dev/null 2>&1 || true
      exit 0
    fi
    ${pkgs.firefox}/bin/firefox --new-window "$url" >/dev/null 2>&1 &
    window_id=""
    for _ in $(seq 1 80); do
      window_id="$(find_window)"
      if [ -n "$window_id" ]; then break; fi
      sleep 0.15
    done
    if [ -z "$window_id" ]; then exit 0; fi
    niri msg action move-window-to-floating --id "$window_id" >/dev/null 2>&1 || true
    niri msg action set-window-width --id "$window_id" 380 >/dev/null 2>&1 || true
    niri msg action set-window-height --id "$window_id" 720 >/dev/null 2>&1 || true
    size="$(niri msg --json focused-output 2>/dev/null | "$jq" -r '"\(.logical.width // 1920) \(.logical.height // 1080)"' 2>/dev/null || echo "1920 1080")"
    out_w="''${size%% *}"
    x=$(( out_w - 380 - 24 ))
    niri msg action move-floating-window --id "$window_id" -x "$x" -y 24 >/dev/null 2>&1 || true
  '';
in
{
  # ── Linux desktop/user packages ─────────────────────
  home.packages = with pkgs; [
    inputs.antigravity-nix.packages.${pkgs.stdenv.hostPlatform.system}.google-antigravity-cli

    qbittorrent
    gimp
    ghostty
    zed-editor
    obsidian
    prismLauncher

    pavucontrol
    helvum

    appimage-run # FHS wrapper needed to run AppImages on NixOS

    # VODKA (GTA VI Xbox Series runtime) on Linux
    umu-launcher # launches vodka.exe through Proton
    cabextract # extracts the Microsoft shader compiler DLL
    vulkan-tools
  ];

  # VILauncher (GTA VI mod launcher) ships as an AppImage; run it through
  # appimage-run since NixOS has no generic dynamic loader.
  xdg.desktopEntries.vilauncher = {
    name = "VILauncher";
    comment = "A community launcher for VIctory-based projects";
    exec = "appimage-run ${config.home.homeDirectory}/Applications/VILauncher/VILauncher.AppImage";
    icon = "${config.home.homeDirectory}/Applications/VILauncher/VILauncher.png";
    categories = [ "Game" ];
    terminal = false;
    type = "Application";
  };

  # GTA VI through VODKA-RDNA (AMD fork) with the tuned wrapper.
  xdg.desktopEntries.vodka-gta6 = {
    name = "GTA VI (VODKA)";
    comment = "Grand Theft Auto VI on the VODKA Xbox Series compatibility layer (AMD/Linux)";
    exec = "${config.home.homeDirectory}/Applications/VodkaRDNA/play-gta6.sh";
    icon = "${config.home.homeDirectory}/Applications/VodkaRDNA/icon.png";
    categories = [ "Game" ];
    terminal = false;
    type = "Application";
  };

  # Open folders in Dux Files from browsers, launchers, and other applications.
  xdg.mimeApps = {
    enable = true;
    defaultApplications."inode/directory" = [ "dev.duxlabs.files.desktop" ];
  };

  programs.bash.initExtra = ''
    alias switch="sudo nixos-rebuild switch --flake ."
  '';

  home.file.".zshrc".text = lib.mkAfter ''
    alias switch="sudo nixos-rebuild switch --flake ."
  '';

  # Niri config lives in dotfiles/niri/config.kdl. Home Manager substitutes
  # absolute Nix store paths for core launchers so the session does not depend
  # on inherited PATH ordering.
  xdg.configFile."niri/config.kdl" = {
    force = true;
    text = builtins.replaceStrings
      [
        "@ghostty@"
        "@firefox@"
        "@playerctl@"
        "@onePassword@"
        "@cursorTheme@"
        "@cursorSize@"
        "@piVoiceToggle@"
      ]
      [
        "${pkgs.ghostty}/bin/ghostty"
        "${pkgs.firefox}/bin/firefox"
        "${pkgs.playerctl}/bin/playerctl"
        "${pkgs._1password-gui}/bin/1password"
        "Bibata-Modern-Ice"
        "24"
        "${piVoiceToggle}"
      ]
      (builtins.readFile ../../dotfiles/niri/config.kdl);
  };

  xdg.configFile."dms/plugins/DisplayOff" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/dms/plugins/DisplayOff";
    force = true;
  };

  # Steam is installed, but do not auto-launch it while the niri session and
  # xwayland-satellite setup are being stabilized. Steam may create XDG
  # autostart entries itself, so remove the common variants on activation.
  home.activation.disableSteamAutostart = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
    rm -f \
      "$HOME/.config/autostart/steam.desktop" \
      "$HOME/.config/autostart/Steam.desktop" \
      "$HOME/.config/autostart/steam"*.desktop \
      "$HOME/.config/autostart/Steam"*.desktop
  '';
}
