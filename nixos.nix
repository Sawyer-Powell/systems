{ config, pkgs, lib, inputs, ... }:

{
  # ── Nixpkgs / Nix ───────────────────────────────────
  nixpkgs.config.allowUnfree = true;
  nix.settings = {
    experimental-features = [ "nix-command" "flakes" ];
    extra-substituters = [
      "https://nix.unom.io"
      "https://biri.cachix.org"
    ];
    extra-trusted-public-keys = [
      "punktfunk-cache-1:yhOJmHxzg6tzXpxSFzlYn6Pc6r0jHprsWqt8MZC654o="
      "biri.cachix.org-1:/7mkl8JUUmW3uumnU8XfqsAyDrKq0+H/EkS3Mpb8T6k="
    ];
  };
  nix.gc = {
    automatic = true;
    dates = "weekly";
    options = "--delete-older-than 7d";
  };

  # ── Locale ──────────────────────────────────────────
  time.timeZone = "America/Los_Angeles";

  # ── Networking ──────────────────────────────────────
  networking.networkmanager.enable = true;

  # Run generic Linux binaries such as pi-live-voice's bundled
  # pi-codex-voice helper (needs libasound for ALSA capture/playback).
  programs.nix-ld.enable = true;
  programs.nix-ld.libraries = with pkgs; [ alsa-lib ];

  # ── Firefox ─────────────────────────────────────────
  # Wayland HDR video output (uses compositor color management; biri/niri).
  # Enterprise policy so every Firefox profile picks it up at startup.
  environment.etc."firefox/policies/policies.json".text = builtins.toJSON {
    policies.Preferences = {
      "gfx.color_management.hdr" = {
        Value = true;
        Status = "default";
      };
    };
  };

  # ── Audio ───────────────────────────────────────────
  services.pipewire = {
    enable = true;
    audio.enable = true;
    pulse.enable = true;
    alsa.enable = true;
    jack.enable = true;
  };

  # ── Graphics ────────────────────────────────────────
  hardware.graphics = {
    enable = true;
    enable32Bit = true;
    extraPackages = with pkgs; [
      libva-vdpau-driver
      libvdpau-va-gl
    ];
  };

  # ── Secrets / keyring ───────────────────────────────
  # GNOME Keyring provides the Freedesktop Secret Service used by apps like Zed.
  # greetd (Dux Greeter) unlocks it via PAM when logging in with the user password.
  services.gnome.gnome-keyring.enable = true;
  security.pam.services.greetd.enableGnomeKeyring = true;
  environment.systemPackages = with pkgs; [
    libsecret # secret-tool for shell secret cache reads/writes
    seahorse  # GUI for inspecting the login keyring
  ];

  # 1Password remains the source of truth for SSH keys, Git signing, and
  # explicitly loaded shell/API secrets.
  programs._1password.enable = true;
  programs._1password-gui = {
    enable = true;
    polkitPolicyOwners = [ "sawyer" ];
  };

  # ── Docker ──────────────────────────────────────────
  virtualisation.docker = {
    enable = true;
    enableOnBoot = true;
  };

  # ── User ────────────────────────────────────────────
  users.users.sawyer = {
    isNormalUser = true;
    linger = true;
    extraGroups = [
      "wheel"
      "networkmanager"
      "audio"
      "video"
      "render"
      "input"
      "docker"
    ];
    openssh.authorizedKeys.keys = [
      "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGaDe/QoajHR6CMl2DdVPtHyXCs5LuL3w8RBwi4xPquV sawyer@Sawyers-MacBook-Pro.local"
      "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIF1AbbXZzfx3O4xtwBzMSGetMEy9AfLRHwdN339qE2gq id_ed25519"
    ];
  };

  # ── SSH for remote management ───────────────────────
  services.openssh = {
    enable = true;
    hostKeys = [
      {
        path = "/etc/ssh/ssh_host_mldsa44_ed25519_key";
        type = "mldsa44-ed25519";
      }
      {
        bits = 4096;
        path = "/etc/ssh/ssh_host_rsa_key";
        type = "rsa";
      }
    ];
    settings = {
      PasswordAuthentication = false;
      KexAlgorithms = [
        "mlkem768x25519-sha256"
        "sntrup761x25519-sha512"
        "sntrup761x25519-sha512@openssh.com"
        "ecdh-sha2-nistp384"
        "ecdh-sha2-nistp521"
        "diffie-hellman-group16-sha512"
        "diffie-hellman-group18-sha512"
      ];
    };
  };

  # ── Firmware / Bluetooth ────────────────────────────
  hardware.enableRedistributableFirmware = true;
  hardware.bluetooth = {
    enable = true;
    powerOnBoot = true;
  };
}
