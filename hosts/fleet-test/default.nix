{ ... }:

{
  imports = [
    ../../modules/fleet/base.nix
    ../../modules/fleet/disko.nix
  ];

  networking.hostName = "fleet-test";
  networking.firewall.allowedTCPPorts = [ 80 443 ];
}
