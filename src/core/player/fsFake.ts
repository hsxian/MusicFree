/** 测试替身：slots 等测试经 playbackFileCache 间接加载 react-native-fs 时顶替原生模块 */
export const exists = jest.fn(async () => false);
export const mkdir = jest.fn(async () => undefined);
export const unlink = jest.fn(async () => undefined);
export const readFile = jest.fn(async () => '');
export const writeFile = jest.fn(async () => undefined);
