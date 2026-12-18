import { tr } from './index.ts'

export function effortLabel(effort?: string) {
  switch (effort) {
    case undefined: return tr('config.effortDefault')
    case 'enabled': return tr('config.effortEnabled')
    case 'none': return tr('config.effortNone')
    case 'minimal': return tr('config.effortMinimal')
    case 'low': return tr('config.effortLow')
    case 'medium': return tr('config.effortMedium')
    case 'high': return tr('config.effortHigh')
    case 'xhigh': return tr('config.effortExtraHigh')
    case 'max': return tr('config.effortMax')
    default: return effort
  }
}
