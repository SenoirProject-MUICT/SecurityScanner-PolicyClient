import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dateRange from '../../date-range/harness/vite.config.mjs'

export default { ...dateRange, root: path.dirname(fileURLToPath(import.meta.url)) }
