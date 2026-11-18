# Studio 交互演示工具包

复制 [参数演示模板](parameter-demo.html)，它可以直接在浏览器打开。模板里的 `mountDemo({ slope }, render)` 绑定数字输入，把读数汇成一份状态后交给 `render`。加入更多数字输入时，把它们传入同一个对象，并在 `render` 中一起更新 SVG 和读数。滑条适用于连续参数，离散状态可以改成两个按钮并在首尾禁用对应按钮。

## 发布到学习助手

用 `study_show` 提交完整的 HTML 字符串，例如 `{"id":"slope","title":"斜率如何改变直线","html":"<!doctype html><html>…</html>"}`。在讲解对应位置写下引用。

````markdown
```study-visual
slope
```
````

## 放入学习文档

生成时把完整页面写在 `course-demo` 围栏中，应用会将它存到 `附件/可视化/`。已有课程也可以直接把 HTML 放到这个目录，用下面的引用放在讲解旁边。

````markdown
```course-figure
{"path":"附件/可视化/slope.html","alt":"调节斜率，观察直线转动"}
```
````

页面通过独立沙箱执行。使用内联样式、脚本、SVG 和 `data:` 图片。准备有意义的初始状态，控件变化时重算全部依赖值，并在小宽度下检查标签与图形。
