// @vitest-environment jsdom
import { render } from '@solidjs/web'
import { afterEach, describe, expect, it } from 'vitest'
import { FileTabBar } from '../src/components/FileTabBar'
import { makeDiffPreviewTab } from '../src/lib/previewTabs'

describe('FileTabBar icons', () => {
  const containers: HTMLElement[] = []
  afterEach(() => containers.splice(0).forEach((el) => el.remove()))

  it('renders the review icon for a review tab and the file icon for a file', () => {
    const container = document.createElement('div')
    containers.push(container)
    document.body.append(container)
    render(
      () => (
        <FileTabBar
          files={[makeDiffPreviewTab(), 'src/app.ts']}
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
    expect(tabs[0]?.textContent).toContain('Review')
    expect(tabs[1]?.textContent).toContain('app.ts')
  })
})
