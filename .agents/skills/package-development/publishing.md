# Publishing A Package

Compare the package manifest with a neighboring published package in the same
family.

- Keep development `exports` and `publishConfig.exports` aligned by key.
  Source targets become their intended built targets; blocked internal and
  legacy paths remain blocked.
- Check current AI documentation copy tooling and the package `files` list for
  every file required in the published payload.
- Ensure each public source entrypoint has exactly one published counterpart
  and no internal entrypoint becomes exposed.

Run the current root build so publication payload generation executes. Create a
tarball in a temporary destination without publishing, inspect its file list,
and inspect the packed `package.json` whenever manifest transformation matters.

## First Release

`release.yml` publishes over OIDC, which only works for packages that already
exist on npm. Until a new package is set up, its publish fails and the npm
promote workflow holds back `latest` for every package. Before the first
"Version Packages" merge that includes it, an npm maintainer must:

1. Publish a placeholder version to create the package.
2. Add the two trusted publisher configurations listed in
   `packages/tools/npm-promote/README.md`. npm expires a configuration that has
   no successful publish within 2 days, so add them shortly before the release.

Report this as outstanding when handing off a new published package.

This branch is complete when package and root checks pass and the packed
surface contains exactly the intended files, exports, and metadata.
