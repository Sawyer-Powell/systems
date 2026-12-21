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
      ]
      [
        "${pkgs.ghostty}/bin/ghostty"
        "${pkgs.firefox}/bin/firefox"
        "${pkgs.playerctl}/bin/playerctl"
        "${pkgs._1password-gui}/bin/1password"
        "Bibata-Modern-Ice"
        "24"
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
