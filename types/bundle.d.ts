export declare const SELF: '@ai-ecoverse/slicc-runtime';
export declare const USAGE: string;
export declare function resolveSpecifier(specifier: string, from: string): string;
export declare function bundle(entry: string): string;
export declare function main(
  args: string[],
  options?: { stderr?: { write(text: string): unknown } }
): number;
