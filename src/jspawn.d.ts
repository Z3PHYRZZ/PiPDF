declare module '@jspawn/qpdf-wasm/qpdf.mjs' {
  const factory: (opts?: { locateFile?: (file: string) => string; [k: string]: unknown }) => Promise<{
    FS: {
      writeFile: (path: string, data: Uint8Array) => void
      readFile: (path: string) => Uint8Array
      unlink?: (path: string) => void
    }
    callMain: (args: string[]) => void
  }>
  export default factory
}

declare module '@jspawn/qpdf-wasm/qpdf.wasm?url' {
  const url: string
  export default url
}
