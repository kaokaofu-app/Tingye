// 图形只加载一次。图标使用按钮的文字颜色，深浅主题和禁用态可以共用同一份路径。
export function icon(name, size = 20) {
  return `<svg class="glyph" data-glyph="${name}" aria-hidden="true" focusable="false" width="${size}" height="${size}" fill="currentColor"><use href="/art/controls.svg#${name}"></use></svg>`;
}
