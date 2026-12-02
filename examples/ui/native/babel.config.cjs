// Strip workspace TypeScript before Expo's Flow transform, which rejects
// TypeScript `declare` class fields.
module.exports = (api) => {
  api.cache(true)
  const preset = require.resolve("babel-preset-expo", {
    paths: [require.resolve("expo/package.json")]
  })
  return {
    presets: [preset],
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
