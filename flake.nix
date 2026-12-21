{
  description = "Sawyer's NixOS and macOS systems";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    home-manager = {
      url = "github:nix-community/home-manager";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    nix-darwin = {
      url = "github:nix-darwin/nix-darwin/master";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    agents = {
      url = "git+ssh://git@github.com/Sawyer-Powell/agents.git";
      flake = false;
    };
    antigravity-nix = {
      url = "github:jacopone/antigravity-nix";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    pdf_ocr = {
      url = "git+ssh://git@github.com/Sawyer-Powell/pdf_ocr.git";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    rex = {
      url = "https://pkgs.superlogical.com/rex/nix/stable.tar.gz";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    # Daily-updated AI coding agents (includes pi). Deliberately does not follow
    # our nixpkgs so the numtide binary cache keeps hitting.
    llm-agents.url = "github:numtide/llm-agents.nix";
    moonshine = {
      url = "github:hgaiser/moonshine";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    # Deliberately does not follow our nixpkgs so the nix.unom.io binary cache
    # hits for punktfunk-host, punktfunk-gamescope, punktfunk-web, and scripting.
    punktfunk.url = "git+https://git.unom.io/unom/punktfunk?ref=nix-stable";
    # niri fork with virtual outputs for Punktfunk. Follows our nixpkgs so niri
    # links the same Mesa/driver stack as the rest of the system.
    biri = {
      url = "github:barrulus/biri";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    disko = {
      url = "github:nix-community/disko";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    nixos-hardware = {
      url = "github:NixOS/nixos-hardware";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs = { self, nixpkgs, home-manager, nix-darwin, disko, ... }@inputs:
  let
    systems = [
      "x86_64-linux"
      "aarch64-linux"
      "aarch64-darwin"
    ];

    packageOutputs = import ./packages.nix {
      inherit self nixpkgs systems;
    };

    thinkpad = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      specialArgs = { inherit inputs; };
      modules = [
        ./hosts/thinkpad
        disko.nixosModules.disko

        home-manager.nixosModules.home-manager
        {
          home-manager.useGlobalPkgs = true;
          home-manager.useUserPackages = true;
          home-manager.backupFileExtension = "hm-backup";
          home-manager.extraSpecialArgs = {
            inherit inputs;
            username = "sawyer";
            userHome = "/home/sawyer";
            dotfilesDir = "/home/sawyer/nixos-config/dotfiles";
            isPersonal = true;
            systemConfigName = "thinkpad";
          };
          home-manager.users.sawyer.imports = [
            ./home/sawyer
            ./home/sawyer/thinkpad.nix
          ];
        }
      ];
    };

  in
  packageOutputs
  // {
    # ── NixOS systems ─────────────────────────────────
    nixosConfigurations.couchtop = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      specialArgs = { inherit inputs; };
      modules = [
        ./hosts/couchtop

        home-manager.nixosModules.home-manager
        {
          home-manager.useGlobalPkgs = true;
          home-manager.useUserPackages = true;
          home-manager.backupFileExtension = "hm-backup";
          home-manager.extraSpecialArgs = {
            inherit inputs;
            username = "sawyer";
            userHome = "/home/sawyer";
            dotfilesDir = "/home/sawyer/nixos-config/dotfiles";
            isPersonal = true;
            systemConfigName = "couchtop";
          };
          home-manager.users.sawyer.imports = [
            ./home/sawyer
            ./home/sawyer/linux.nix
            ./home/sawyer/pi-roam.nix
          ];
        }
      ];
    };

    # Minimal cloud NixOS base installed once with nixos-anywhere + disko.
    # Snapshots of this host become the private fleet base image.
    nixosConfigurations.fleet-base = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      specialArgs = { inherit inputs; };
      modules = [
        ./hosts/fleet-base
        disko.nixosModules.disko
      ];
    };

    # A disposable cloud VPS target, installed with nixos-anywhere + disko.
    # Keep it free of desktop assumptions or Home Manager.
    nixosConfigurations.fleet-test = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      specialArgs = { inherit inputs; };
      modules = [
        ./hosts/fleet-test
        disko.nixosModules.disko
      ];
    };

    nixosConfigurations.thinkpad = thinkpad;

    # ── macOS systems ─────────────────────────────────
    darwinConfigurations.personal-macbook = nix-darwin.lib.darwinSystem {
      system = "aarch64-darwin";
      specialArgs = {
        inherit inputs;
        username = "sawyer";
        userHome = "/Users/sawyer";
      };
      modules = [
        ./hosts/personal-macbook
        home-manager.darwinModules.home-manager
        {
          home-manager.useGlobalPkgs = true;
          home-manager.useUserPackages = true;
          home-manager.backupFileExtension = "hm-backup";
          home-manager.extraSpecialArgs = {
            inherit inputs;
            username = "sawyer";
            userHome = "/Users/sawyer";
            dotfilesDir = "/Users/sawyer/repos/systems/dotfiles";
            systemsDir = "/Users/sawyer/repos/systems";
            systemConfigName = "personal-macbook";
            isPersonal = true;
          };
          home-manager.users.sawyer.imports = [
            ./home/sawyer
            ./home/sawyer/darwin.nix
          ];
        }
      ];
    };

    # A deliberately minimal work profile: shared development tools and
    # dotfiles, without personal identity, signing, secrets, or synchronization.
    darwinConfigurations.work-macbook = nix-darwin.lib.darwinSystem {
      system = "aarch64-darwin";
      specialArgs = {
        inherit inputs;
        username = "sawyerpowell";
        userHome = "/Users/sawyerpowell";
      };
      modules = [
        ./hosts/work-macbook
        home-manager.darwinModules.home-manager
        {
          home-manager.useGlobalPkgs = true;
          home-manager.useUserPackages = true;
          home-manager.backupFileExtension = "hm-backup";
          home-manager.extraSpecialArgs = {
            inherit inputs;
            username = "sawyerpowell";
            userHome = "/Users/sawyerpowell";
            dotfilesDir = "/Users/sawyerpowell/repos/systems/dotfiles";
            systemsDir = "/Users/sawyerpowell/repos/systems";
            systemConfigName = "work-macbook";
            isPersonal = false;
          };
          home-manager.users.sawyerpowell.imports = [
            ./home/sawyer
            ./home/sawyer/darwin.nix
          ];
        }
      ];
    };
  };
}
