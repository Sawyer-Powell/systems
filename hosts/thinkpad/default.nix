{ config, pkgs, lib, inputs, ... }:

{
  imports = [
    ./hardware-configuration.nix
    ./disko.nix
    ../../nixos.nix
    inputs.nixos-hardware.nixosModules.lenovo-thinkpad-p14s-amd-gen3
  ];

  # ── Identity ────────────────────────────────────────
  networking.hostName = "thinkpad";

  # ── Boot / hardware ─────────────────────────────────
  boot.loader.systemd-boot.enable = true;
  boot.loader.efi.canTouchEfiVariables = true;

  # Keep the laptop lean: no Docker and no 32-bit graphics stack (no Steam/Wine).
  virtualisation.docker.enable = lib.mkForce false;
  hardware.graphics.enable32Bit = lib.mkForce false;

  # No screen-reader stack (saves ~1 GB on the installer image; not needed).
  services.speechd.enable = lib.mkForce false;

  # Laptop power management, lid suspend, fingerprint reader.
  services.upower.enable = true;
  services.power-profiles-daemon.enable = true;
  services.fprintd.enable = true;
  zramSwap.enable = true;

  # Tailscale mesh VPN. Authentication stays an explicit one-time
  # `sudo tailscale up`.
  services.tailscale = {
    enable = true;
    openFirewall = true;
  };

  # Desktop file-management support: trash/network locations and removable drives.
  services.gvfs.enable = true;
  services.udisks2.enable = true;

  # ── System packages ────────────────────────────────
  environment.systemPackages = with pkgs; [
    jq
    ripgrep
    gh
    (pkgs.mpv.override { youtubeSupport = false; })
    playerctl
    brightnessctl
    bibata-cursors
    xwayland-satellite
    dux-gop
  ];

  fonts.packages = [ pkgs.nerd-fonts.jetbrains-mono ];

  # ── Niri Wayland compositor + Dux desktop suite ────
  programs.niri.enable = true;
  systemd.user.services.niri.enableDefaultPath = false;

  programs.dux-shell.enable = true;

  services.displayManager.dux-greeter = {
    enable = true;
    compositor = {
      name = "niri";
      customConfig = ''
        output "eDP-1" {
            scale 2.0
        }

        cursor {
            xcursor-theme "Bibata-Modern-Ice"
            xcursor-size 24
        }
      '';
    };
    configHome = "/home/sawyer";
  };

  programs.dux-files = {
    enable = true;
    systemd.enable = true;
    portal.enable = true;
  };
  xdg.portal.config.niri."org.freedesktop.impl.portal.FileChooser" = [ "dfiles" ];

  programs.dux-search.enable = true;
  services.displayManager.defaultSession = "niri";

  system.stateVersion = "25.11";
}
