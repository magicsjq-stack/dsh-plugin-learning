/**
 * Client 端代码（跑在你的浏览器/界面里）。
 * 这一课的全部"本事"就在这个文件里：在输入框下方画一个小徽章。
 */
window.__ModuleLoader__.load({
  // 必须和 package.json 里的 name 一致，否则界面加载不到这个模块
  id: '@local/hello-dsh',

  factory(require) {
    // React 由 DSH 提供，不用自己安装、也不要用 import
    const React = require('react');
    const h = React.createElement;

    // 想改徽章上的字，就改这一行。改完刷新页面就能看到。
    const TEXT = '插件开发 · Day 1';

    // 这就是一个普通的 React 组件，返回一段界面结构
    function Badge() {
      return h(
        'div',
        {
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            margin: '2px 0 6px 2px',
            padding: '2px 10px',
            borderRadius: '999px',
            background: 'rgba(36, 123, 191, 0.12)',
            color: '#247bbf',
            fontSize: '12px',
            lineHeight: '18px',
            userSelect: 'none',
          },
        },
        h('span', {
          style: {
            width: '6px',
            height: '6px',
            borderRadius: '50%',
            background: '#247bbf',
          },
        }),
        TEXT,
      );
    }

    return {
      // 声明"我需要用到 slots 这个服务"，下面才能用 ctx.slots
      inject: ['slots'],

      apply(ctx) {
        // 往"输入框下方"这个位置插一个东西，插进去的就是 Badge 组件
        ctx.slots.inject('conversation.composer.dock', () =>
          ctx.slots.register(
            {
              name: 'conversation.composer.dock', // 插到哪个位置
              id: 'hello-dsh',                   // 这段插件的编号
              order: 5,                          // 越小越靠前
            },
            Badge, // 插进去画什么
          ),
        );
      },
    };
  },
});
