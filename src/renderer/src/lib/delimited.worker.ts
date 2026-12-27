import { DelimitedData, sourceRecords } from './delimitedData'
import type { DelimitedRequest, DelimitedResponse } from './delimitedWorker'

let table: DelimitedData
let revision = 0
function send(reply: DelimitedResponse) {
  self.postMessage(reply, { transfer: reply.type === 'source' ? [reply.starts.buffer] : [] })
}

self.onmessage = ({ data }: MessageEvent<DelimitedRequest>) => {
  try {
    switch (data.type) {
      case 'source':
        send({ type: 'source', starts: sourceRecords(data) })
        break
      case 'load':
        table = new DelimitedData(data)
        break
      case 'query':
        revision = data.revision
        send({ type: 'summary', revision, summary: table.query(data.query) })
        break
      case 'page':
        if (revision === data.revision) send({ type: 'page', revision, page: table.page(data.bounds) })
        break
      case 'copy':
        if (revision === data.revision) send({ type: 'copy', revision, text: table.copy(data.bounds) })
        break
    }
  } catch (error) {
    send({ type: 'error', copying: data.type === 'copy',
      message: error instanceof Error ? error.message : 'Could not read the table.' })
  }
}
