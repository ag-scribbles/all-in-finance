// Files that the build puts in the app as text, and packages without types.
declare module '*.html' { const text: string; export default text; }
declare module 'pdfjs-dist/legacy/build/pdf.worker.mjs';
