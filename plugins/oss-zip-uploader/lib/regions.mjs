export const DEFAULT_REGION = 'oss-us-west-1'

export const DOMESTIC_REGIONS = [
  { id: 'oss-cn-hangzhou', name: '华东1（杭州）', group: 'domestic', endpoint: 'oss-cn-hangzhou.aliyuncs.com' },
  { id: 'oss-cn-shanghai', name: '华东2（上海）', group: 'domestic', endpoint: 'oss-cn-shanghai.aliyuncs.com' },
  { id: 'oss-cn-nanjing', name: '华东5（南京-本地地域）', group: 'domestic', endpoint: 'oss-cn-nanjing.aliyuncs.com' },
  { id: 'oss-cn-fuzhou', name: '华东6（福州-本地地域）', group: 'domestic', endpoint: 'oss-cn-fuzhou.aliyuncs.com' },
  { id: 'oss-cn-wuhan-lr', name: '华中1（武汉-本地地域）', group: 'domestic', endpoint: 'oss-cn-wuhan-lr.aliyuncs.com' },
  { id: 'oss-cn-qingdao', name: '华北1（青岛）', group: 'domestic', endpoint: 'oss-cn-qingdao.aliyuncs.com' },
  { id: 'oss-cn-beijing', name: '华北2（北京）', group: 'domestic', endpoint: 'oss-cn-beijing.aliyuncs.com' },
  { id: 'oss-cn-zhangjiakou', name: '华北3（张家口）', group: 'domestic', endpoint: 'oss-cn-zhangjiakou.aliyuncs.com' },
  { id: 'oss-cn-huhehaote', name: '华北5（呼和浩特）', group: 'domestic', endpoint: 'oss-cn-huhehaote.aliyuncs.com' },
  { id: 'oss-cn-wulanchabu', name: '华北6（乌兰察布）', group: 'domestic', endpoint: 'oss-cn-wulanchabu.aliyuncs.com' },
  { id: 'oss-cn-shenzhen', name: '华南1（深圳）', group: 'domestic', endpoint: 'oss-cn-shenzhen.aliyuncs.com' },
  { id: 'oss-cn-heyuan', name: '华南2（河源）', group: 'domestic', endpoint: 'oss-cn-heyuan.aliyuncs.com' },
  { id: 'oss-cn-guangzhou', name: '华南3（广州）', group: 'domestic', endpoint: 'oss-cn-guangzhou.aliyuncs.com' },
  { id: 'oss-cn-chengdu', name: '西南1（成都）', group: 'domestic', endpoint: 'oss-cn-chengdu.aliyuncs.com' }
]

export const OVERSEAS_REGIONS = [
  { id: 'oss-us-west-1', name: '美国（硅谷）', group: 'overseas', endpoint: 'oss-us-west-1.aliyuncs.com' },
  { id: 'oss-us-east-1', name: '美国（弗吉尼亚）', group: 'overseas', endpoint: 'oss-us-east-1.aliyuncs.com' },
  { id: 'oss-cn-hongkong', name: '中国香港', group: 'overseas', endpoint: 'oss-cn-hongkong.aliyuncs.com' },
  { id: 'oss-ap-southeast-1', name: '新加坡', group: 'overseas', endpoint: 'oss-ap-southeast-1.aliyuncs.com' },
  { id: 'oss-ap-southeast-3', name: '马来西亚（吉隆坡）', group: 'overseas', endpoint: 'oss-ap-southeast-3.aliyuncs.com' },
  { id: 'oss-ap-southeast-5', name: '印度尼西亚（雅加达）', group: 'overseas', endpoint: 'oss-ap-southeast-5.aliyuncs.com' },
  { id: 'oss-ap-southeast-6', name: '菲律宾（马尼拉）', group: 'overseas', endpoint: 'oss-ap-southeast-6.aliyuncs.com' },
  { id: 'oss-ap-southeast-7', name: '泰国（曼谷）', group: 'overseas', endpoint: 'oss-ap-southeast-7.aliyuncs.com' },
  { id: 'oss-ap-northeast-1', name: '日本（东京）', group: 'overseas', endpoint: 'oss-ap-northeast-1.aliyuncs.com' },
  { id: 'oss-ap-northeast-2', name: '韩国（首尔）', group: 'overseas', endpoint: 'oss-ap-northeast-2.aliyuncs.com' },
  { id: 'oss-eu-central-1', name: '德国（法兰克福）', group: 'overseas', endpoint: 'oss-eu-central-1.aliyuncs.com' },
  { id: 'oss-eu-west-1', name: '英国（伦敦）', group: 'overseas', endpoint: 'oss-eu-west-1.aliyuncs.com' },
  { id: 'oss-me-east-1', name: '阿联酋（迪拜）', group: 'overseas', endpoint: 'oss-me-east-1.aliyuncs.com' },
  { id: 'oss-na-south-1', name: '墨西哥', group: 'overseas', endpoint: 'oss-na-south-1.aliyuncs.com' }
]

export const ALL_REGIONS = [...DOMESTIC_REGIONS, ...OVERSEAS_REGIONS]

export function normalizeRegion(raw) {
  let clean = String(raw || '').trim()
  if (!clean) return DEFAULT_REGION
  clean = clean.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
  clean = clean.replace(/\.aliyuncs\.com$/i, '')
  return clean || DEFAULT_REGION
}

export function isDomesticRegion(regionId) {
  const id = normalizeRegion(regionId).toLowerCase()
  return id.startsWith('oss-cn-') && id !== 'oss-cn-hongkong'
}

export function getRegionEndpoint(regionId, accelerate = false) {
  if (accelerate) return 'oss-accelerate.aliyuncs.com'
  const raw = String(regionId || '').trim()
  if (!raw) return `${DEFAULT_REGION}.aliyuncs.com`
  const cleaned = raw.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
  if (cleaned.includes('.')) return cleaned
  return `${cleaned}.aliyuncs.com`
}

export function getRegionMeta(regionId) {
  const normalized = normalizeRegion(regionId)
  return (
    ALL_REGIONS.find((r) => r.id === normalized) || {
      id: normalized,
      name: normalized,
      group: isDomesticRegion(normalized) ? 'domestic' : 'overseas',
      endpoint: getRegionEndpoint(normalized, false)
    }
  )
}
