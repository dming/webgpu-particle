/// <reference types="vite/client" />

declare module '*.wgsl?raw' {
  const source: string;
  export default source;
}

declare module '*.json' {
  const value: unknown;
  export default value;
}
