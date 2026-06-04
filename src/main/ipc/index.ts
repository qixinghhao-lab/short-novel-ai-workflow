import { registerProviderHandlers } from './providers'
import { registerProjectHandlers } from './projects'
import { registerNodeHandlers } from './nodes'
import { registerChapterHandlers } from './chapters'

export function registerAllIpc(): void {
  registerProviderHandlers()
  registerProjectHandlers()
  registerNodeHandlers()
  registerChapterHandlers()
}
