// 暂无数据占位组件：统一插画 + 主文案 + 副文案 + 内置操作按钮/插槽
Component({
  properties: {
    // 主文案
    title: { type: String, value: '暂无数据' },
    // 副文案，可选
    desc: { type: String, value: '' },
    // 操作按钮文字，传入即展示胶囊按钮，点击触发 action 事件
    action: { type: String, value: '' },
  },
  methods: {
    onAction() {
      this.triggerEvent('action')
    },
  },
})
