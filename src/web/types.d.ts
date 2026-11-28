declare namespace JSX {
  type Element = import("react").JSX.Element;
}

declare module "*.woff?url" {
  const url: string;
  export default url;
}
