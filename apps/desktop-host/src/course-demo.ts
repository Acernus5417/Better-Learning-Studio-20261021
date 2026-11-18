import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import { CourseLibraryError, type CourseLibrary } from './course-library.ts'

/** Isolate authored demos from Studio and allow only their inline resources. */
export const studyPageHeaders = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; base-uri 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
}

/** Serve only standalone pages in the course's visual assets directory. */
export function registerCourseDemo(ctx: Context, library: CourseLibrary): void {
  ctx.connection.fetch.register({
    path: '/api/better-learning/course-demo', methods: ['GET'], requestBody: 'buffered',
    fetch: async (request) => {
      const params = new URL(request.url).searchParams
      try {
        const data = await library.courseDemo(params.get('id') ?? '', params.get('path') ?? '')
        return new Response(new Uint8Array(data), { headers: studyPageHeaders })
      } catch (error) {
        return new Response(null, { status: error instanceof CourseLibraryError ? error.status : 404 })
      }
    },
  })
}
