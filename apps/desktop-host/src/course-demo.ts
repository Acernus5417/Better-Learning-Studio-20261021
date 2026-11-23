import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import { CourseLibraryError, type CourseLibrary } from './course-library.ts'

/** Isolate authored demos from Studio and allow only their inline resources. */
const studyPageHeaders = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; base-uri 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
}

// Measure the root box even when the document fits. It includes margins collapsed through the body.
// The scrolling element also covers overflow beyond the root, while its viewport floor is ignored.
const layoutReporter = `<script>
(() => {
  const { documentElement: root, body } = document
  if (!body || parent === window) return
  let scheduled = false
  let previous = ''
  function measure() {
    scheduled = false
    const bounds = body.getBoundingClientRect()
    const margin = parseFloat(getComputedStyle(body).marginBottom) || 0
    const viewportWidth = innerWidth
    const scroller = document.scrollingElement || root
    const width = Math.ceil(Math.max(viewportWidth, scroller.scrollWidth, bounds.right))
    const overflow = scroller.scrollHeight > innerHeight ? scroller.scrollHeight : 0
    const contentBottom = Math.max(root.getBoundingClientRect().bottom, bounds.bottom + margin) + scrollY
    const height = Math.max(1, Math.ceil(Math.max(overflow, contentBottom)))
    const dimensions = [width, height, viewportWidth].join(',')
    if (dimensions === previous) return
    previous = dimensions
    parent.postMessage({ type: 'course-demo:size', width, height, viewportWidth }, '*')
  }
  function schedule() {
    if (scheduled) return
    scheduled = true
    setTimeout(measure, 0)
  }
  addEventListener('message', event => {
    if (event.source !== parent || event.data !== 'course-demo:measure') return
    previous = ''
    schedule()
  })
  addEventListener('resize', schedule)
  addEventListener('load', schedule, true)
  const observer = new ResizeObserver(schedule)
  observer.observe(root)
  observer.observe(body)
  schedule()
})()
</script>`

/** Serve an isolated HTML demo with its measured layout available to the embedding view. */
export function studyPageResponse(data: Uint8Array): Response {
  return new Response(new Blob([new Uint8Array(data), layoutReporter]), { headers: studyPageHeaders })
}

/** Serve only standalone pages in the course's visual assets directory. */
export function registerCourseDemo(ctx: Context, library: CourseLibrary): void {
  ctx.connection.fetch.register({
    path: '/api/better-learning/course-demo', methods: ['GET'], requestBody: 'buffered',
    fetch: async (request) => {
      const params = new URL(request.url).searchParams
      try {
        const data = await library.courseDemo(params.get('id') ?? '', params.get('path') ?? '')
        return studyPageResponse(data)
      } catch (error) {
        return new Response(null, { status: error instanceof CourseLibraryError ? error.status : 404 })
      }
    },
  })
}
