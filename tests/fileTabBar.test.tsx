// @vitest-environment jsdom
import { render } from '@solidjs/web'
import { afterEach, describe, expect, it } from 'vitest'
import { FileTabBar } from '../src/components/FileTabBar'
import { makeBrowserTab } from '../src/lib/previewTabs'

describe('FileTabBar icons', () => {
  const containers: HTMLElement[] = []
  afterEach(() => containers.splice(0).forEach((el) => el.remove()))

  it('renders the globe icon for a browser tab and the file icon for a file', () => {
    const container = document.createElement('div')
    containers.push(container)
    document.body.append(container)
    render(
      () => (
        <FileTabBar
          files={[makeBrowserTab(), 'src/app.ts']}
          activeIndex={0}
          onSelect={() => {}}
          onClose={() => {}}
          onNewTab={() => {}}
        />
      ),
      container
    )
    const tabs = container.querySelectorAll('.ftb-tab')
    expect(tabs).toHaveLength(2)
    expect(tabs[0]?.querySelector('.ftb-icon-browser')).toBeTruthy()
    expect(tabs[0]?.textContent).toContain('Browser')
    expect(tabs[1]?.querySelector('.ftb-icon-browser')).toBeNull()
  })
})
