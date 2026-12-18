/** 测试替身：slots 等测试经 paths → react-native-mmkv 加载时的原生模块替身 */
export const createMMKV = () => ({
    set: () => undefined,
    get: () => undefined,
    remove: () => undefined,
    getAllKeys: () => [],
});
