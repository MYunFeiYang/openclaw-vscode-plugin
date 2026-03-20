/**
 * Element Plus ElMessage 默认无关闭按钮；统一包一层，默认 showClose + 合理 duration。
 */
import { ElMessage as EP } from 'element-plus'
import type { MessageParams } from 'element-plus'

/** 侧栏内所有 Message 统一：顶部居中偏下，避免与底部输入区抢视觉 */
const DEFAULTS = {
    showClose: true,
    duration: 5000,
    placement: 'top' as const,
    offset: 24
} as const

function withDismissDefaults(params?: MessageParams): MessageParams {
    if (params == null) {
        return { ...DEFAULTS, message: '' }
    }
    if (typeof params === 'string' || typeof params === 'number') {
        return { ...DEFAULTS, message: String(params) }
    }
    return {
        ...DEFAULTS,
        ...params,
        showClose: params.showClose !== false,
        placement: params.placement ?? DEFAULTS.placement,
        offset: params.offset ?? DEFAULTS.offset
    }
}

/** 与 ElMessage 相同 API，默认带关闭按钮；`duration: 0` 可仍为常驻（需手动关） */
export const ElMessage: typeof EP = new Proxy(EP, {
    apply(_target, _thisArg, args: [MessageParams?]) {
        return (EP as (p?: MessageParams) => ReturnType<typeof EP>)(withDismissDefaults(args[0]))
    },
    get(_target, prop: string | symbol, receiver) {
        if (prop === 'closeAll') {
            return EP.closeAll.bind(EP)
        }
        if (prop === 'closeAllByPlacement') {
            return EP.closeAllByPlacement.bind(EP)
        }
        const raw = Reflect.get(EP, prop, receiver)
        if (typeof raw === 'function') {
            return function patched(first?: MessageParams, ...rest: unknown[]) {
                return (raw as (...a: unknown[]) => unknown).call(EP, withDismissDefaults(first), ...rest)
            }
        }
        return raw
    }
}) as typeof EP
