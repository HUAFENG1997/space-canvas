# 平面改墙与画线（结构覆盖层）

入口：顶部切到「平面」→ 左下角工具条「改墙体 / 画线」（或退出编辑态按 Esc）。修改实时同步到 3D，复用原 WebGL canvas、当前机位与当前会话材质方案，不刷新页面。

## 三种工具

| 工具 | 操作 | 规则 |
| --- | --- | --- |
| 拖墙 | 直接拖动绿色虚线墙线 | 只横平竖直移动；5cm 网格吸附，靠近其他墙线 0.12m 内自动对齐；抓住点所在的正重叠墙段整体平移，相邻房间同步伸缩；拖到最小房宽 0.5m 或其他不合法位置自动截停。平行于移动方向且长度/起点变化的墙边，其洞口按世界坐标原位保持（只有伸出新墙端或重叠时才最小幅度收回，宽度优先不变） |
| 画隔墙 | 在房间内部横拉或竖拉一条线 | 横拉生成水平隔墙、竖拉生成竖直隔墙（5cm 吸附）；切口不能穿过已有门窗、不能紧贴原墙边（0.06m 容差）、切后两边均不得小于 0.5m。新房间 ID 为 `room-N`，`kind` 为 `empty`，继承层高和地面/墙面/木作材质，新隔墙两侧默认无洞口（实心墙） |
| 门窗 | 点墙面空白处加洞口；点色条选中后拖动改位置 | 洞口类型可选门 / 窗 / 敞口，默认宽分别 0.9 / 1.2 / 1.2m，工具条可改类型与宽度或删除。内墙洞口自动镜像同步到共墙邻房（两侧按同一世界坐标精确对齐，历史错位在修改时自愈），移动/改宽/删除同样双侧联动；拖动位置按 5cm 吸附；外墙只改单侧。同边自动避让重叠 |

通用：撤销 / 重做按钮或 `Ctrl/⌘+Z`、`Ctrl/⌘+Shift+Z`（上限 50 步）；「恢复原始」经确认后清除覆盖层并回到原始 `project.json` 的户型（此操作本身也可撤销）。

## 落盘与接口

户型修改不写 `project.json`，而是写独立覆盖层文件：

- 一层：`private/structure.json`；二层：`private/f2/structure.json`（按楼层隔离）。
- 文件格式 `{ "version": 1, "savedAt": "...", "rooms": [...] }`，写入前先写 `.tmp.json` 再原子 rename，并用 `copyFile` 覆盖写同目录 `structure.prev.json` 备份（不执行删除）。
- 启动与 `/api/project` 每次读盘时，服务端校验覆盖层为合法 v1 且 `rooms` 通过 `validateProject`（矩形不重叠、门窗不越界、尺寸下限等），通过后覆盖 `project.rooms` 返回；`structure.json` 损坏时打印警告并回退原户型，不影响启动。`/api/project` 返回顶层字段保持不变。

接口（均按 `?floor=` / 楼层 Cookie 区分楼层）：

- `GET /api/structure` → `{ ok, active, baseRooms, rooms, savedAt }`（`baseRooms` 为原始 `project.json` 的 `rooms`）。
- `POST /api/structure` body `{ version: 1, rooms }` → 校验并保存，返回 `{ ok, active: true, rooms, savedAt }`；不合法返回 400 `{ ok: false, error }` 且不改盘。示例数据源（`source === 'example'`）拒绝写入。
- `POST /api/structure` body `{ revert: true }` → 把当前 `structure.json` 原子改名为 `structure.prev.json`（覆盖旧 `.prev`），返回 `{ ok: true, active: false, rooms: baseRooms }`。

## 3D 原地重建与家具边界

`scene.rebuildStructure(nextRooms, furnitureRooms)` 只释放旧房间几何与自有材质，保留 `renderer`、canvas、`surfaces` 共享贴图、家具模型缓存、`palette` 和相机参数，重建墙地顶、门窗、房间标注、门叶关联、室外轮廓与阳光阴影范围后原地恢复显示。

限制：

1. 只支持矩形房间、横平竖直墙，不支持斜墙或 L 形等非矩形轮廓。矩形房间的一条边只能整条平移（抓住点所在连通搭接段），局部错台拆房请用「画隔墙」。
2. 家具不会随墙自动重排：保持在原房间局部坐标；中心超出房间边界时工具条提示超界件数，由用户到「编辑」中微调，程序不擅自挪动。分房新增的隔间默认为空房，可在「编辑」里摆放家具。
3. 同一会话内材质方案保持不变；刷新页面后本地 A/B 材质缓存键随结构哈希变化，材质回落到 `structure.rooms` 自带的 `finishes`。

纯几何编辑逻辑在 `src/structure-edit.js`（前后端/Node 测试共用），交互层在 `src/plan.js` 的 `edit` 参数与 `main.js` 的 `planEditBridge`。测试：`tests/structure.test.mjs`。
