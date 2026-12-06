// react-native's Platform module exports the object as its default, which its
// own types leave out.
declare module "react-native/Libraries/Utilities/Platform" {
  const Platform: { readonly OS: string }
  export default Platform
}
