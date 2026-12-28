// The parts of the text reader, from the app's own web page. They are kept with the rest of the app, so it works without internet.
const part = async (name: string): Promise<Uint8Array> => {
  const r = await fetch(name);
  if (!r.ok) throw new Error(`${name} did not arrive`);
  return new Uint8Array(await r.arrayBuffer());
};
export const ocrProgram = (): Promise<Uint8Array> => part('reader.wasm');
export const ocrLetters = (): Promise<Uint8Array> => part('letters.bin');
