import { describe, expect, it } from 'vitest'

import { presentAgentMessage } from './tosAgentMessagePresentation'

describe('presentAgentMessage', () => {
  it('将字面量换行、粗体和混合编号列表整理为安全展示块', () => {
    expect(presentAgentMessage('结论：已识别。\\n\\n**下一步**\\n1. 上传参考表\n2、确认字段\n- 等待结果'))
      .toEqual([
        { kind: 'paragraph', items: ['结论：已识别。'] },
        { kind: 'paragraph', items: ['下一步'] },
        { kind: 'list', items: ['上传参考表', '确认字段', '等待结果'] },
      ])
  })

  it('移除成对反引号并忽略空白块', () => {
    expect(presentAgentMessage('  `文件已上传`  \n\n\n  ')).toEqual([
      { kind: 'paragraph', items: ['文件已上传'] },
    ])
  })
})
