# @effect/test

The command line of the Effect test runner, `effect-test`.

It runs the test files of the projects in `test.config.ts`, found from the working directory upwards, on worker threads or child processes, and writes the results to the console. Without a configuration file, it runs every `*.test.ts` file below the working directory, outside `node_modules` and `.git`.

```sh
effect-test                      # run every test file
effect-test math                 # run the files whose path contains "math"
effect-test --project unit       # run the files of the project "unit"
effect-test --name adds          # run the tests whose name contains "adds"
effect-test --tag slow           # run the tests tagged "slow"
effect-test --list               # list the tests instead of running them
```

The exit code is 0 when nothing failed, 1 when a test, suite or file failed, and 2 when the configuration or the arguments are wrong.

Test files and configurations are written with `effect/testing`: `Test` for tests, `TestConfig` for configurations. The command itself is the `TestCli` module of this package, to run it as part of another program.
