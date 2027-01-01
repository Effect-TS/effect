{pkgs, ...}: {
  languages.javascript = {
    enable = true;
    package = pkgs.nodejs_latest;
    pnpm.enable = true;
    bun.enable = true;
  };

  languages.deno.enable = true;
  languages.rust.enable = true;
  languages.python.enable = true;

  packages = [pkgs.lld];
}
