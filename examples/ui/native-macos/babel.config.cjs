// As examples/ui/native/babel.config.cjs, for React Native's own preset. It
// doesn't compile `export * as`, which the kit's index uses.
module.exports = (api) => {
  api.cache(true)
  const preset = require.resolve("@react-native/babel-preset")
  return {
    presets: [preset],
    plugins: [require.resolve("@babel/plugin-transform-export-namespace-from")],
    overrides: [{
      test: (file) => file !== undefined && file.endsWith(".ts"),
      plugins: [[
        require.resolve("@babel/plugin-transform-typescript", {
          paths: [preset]
        }),
        { allowDeclareFields: true, allowNamespaces: true }
      ]]
    }]
  }
}
