import { h } from 'vue'
import { expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import AppSheet from '~/components/AppSheet.vue'
import ImageLightbox from '~/components/ImageLightbox.vue'
import { lightboxSrc, openLightbox } from '~/composables/useUi'

const touch = (el: Element, type: string, x = 10, y = 10) =>
  el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch', clientX: x, clientY: y }))

// On a phone, the viewer opened from a sheet (Tasks to review, a task's sheet,
// the screenshots card) closes alone, by each of its ways: the sheet stays open.
it('closing the image viewer on a phone leaves the sheet under it open', async () => {
  vi.spyOn(window, 'matchMedia').mockImplementation(q => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList)
  const viewer = await mountSuspended(ImageLightbox, { attachTo: document.body })
  const answer = vi.fn()
  const sheet = await mountSuspended(AppSheet, {
    props: { 'open': true, 'title': 'Tasks to review', 'onUpdate:open': (v: boolean) => sheet.setProps({ open: v }) },
    slots: { default: () => [
      h('button', { 'data-testid': 'shot', 'onClick': () => openLightbox(['/a.png', '/b.png']) }),
      h('button', { 'data-testid': 'option', 'onClick': answer }),
    ] },
    attachTo: document.body,
  })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="shot"]')).toBeTruthy())
  await new Promise(r => setTimeout(r, 20)) // Reka listens for outside taps after a tick
  const open = async () => {
    ;(document.querySelector('[data-testid="shot"]') as HTMLElement).click()
    await nextTick()
    expect(document.querySelector('.lightbox')).toBeTruthy()
    document.querySelector('.lightbox img')!.dispatchEvent(new Event('load'))
  }
  const closedAlone = async (way: string) => {
    await vi.waitFor(() => expect(lightboxSrc.value, way).toBe(null))
    await vi.waitFor(() => expect(document.querySelector('.lightbox')).toBeNull())
    await new Promise(r => setTimeout(r, 20))
    expect(sheet.props('open'), way).toBe(true)
  }

  // On a touch, Reka's sheet acts on the click that follows a pointerdown
  // outside it. In a browser, the page renders between the viewer's own click
  // handler and Reka's (on the document): the sheet is dismissible again by then.
  // Synthetic events skip that render, so the click is played in two steps.
  // The close button.
  await open()
  touch(document.querySelector('.lightbox-close')!, 'pointerdown')
  ;(document.querySelector('.lightbox-close') as HTMLElement).dispatchEvent(new MouseEvent('click'))
  await nextTick()
  document.body.click()
  await closedAlone('button')

  // A tap outside the image: the browser's click goes to the viewer if it is
  // still there, otherwise to what is under the finger (a choices option). It
  // must close the viewer without answering that option.
  await open()
  let stage = document.querySelector('.lightbox-stage')!
  touch(stage, 'pointerdown')
  touch(stage, 'pointerup')
  await nextTick()
  ;((document.querySelector('.lightbox-stage') ?? document.querySelector('[data-testid="option"]')) as HTMLElement).click()
  await nextTick()
  document.body.click()
  await closedAlone('outside')
  expect(answer).not.toHaveBeenCalled()

  // A swipe down.
  await open()
  stage = document.querySelector('.lightbox-stage')!
  touch(document.querySelector('.lightbox img')!, 'pointerdown', 100, 100)
  touch(stage, 'pointermove', 100, 400)
  touch(stage, 'pointerup', 100, 400)
  await closedAlone('swipe')

  // The back gesture.
  await open()
  history.back()
  await closedAlone('back')

  sheet.unmount()
  viewer.unmount()
  vi.restoreAllMocks()
})
