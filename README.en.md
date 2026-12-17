# Cocos Multifunctional Toolkit

[简体中文](README.md) · English

This Cocos Creator **3.5.2** project collects performance optimizations, UI components, standalone systems, and common utilities. Each module lives in its own directory under `assets/` and can be copied into another project as needed.

Most UI components are under `assets/Componts`. Spine batching was verified on 3.5.2. Run your own regression checks before using it on another patch release.

## License & Commercial Use

The project's own code is licensed under the GNU General Public License, version 3 only (`GPL-3.0-only`). Third-party code and assets are subject to their respective licenses. [License text](LICENSE) · [English and Simplified Chinese side by side](LICENSE.bilingual.md)

### GitHub and Cocos Store editions

- **GitHub open-source edition** includes the core BatchSpine source code, a test demo, and usage instructions for learning, testing, and development under GPL-3.0.
- **Cocos Store edition** includes a complete runnable demo scene, accompanying configuration, detailed documentation, and a **BatchSpine license for closed-source commercial projects**. Buyers can contact the author for technical support through the product listing. [Product details](https://store.cocos.com/app/detail/8799)

| Use case | Where to get it | License terms |
| --- | --- | --- |
| **Personal learning / private testing** | Free download from GitHub | Use under GPL-3.0. Private use or modification does not require making the source code public. |
| **Distributing open-source games or projects** | Free download from GitHub | When distributing a derivative work covered by GPL-3.0, license the covered work as a whole under GPL-3.0 and make its Corresponding Source available to recipients. |
| **Closed-source commercial games or applications** | **[Buy on Cocos Store](https://store.cocos.com/app/detail/8799)** | The commercial license covers only BatchSpine under [`assets/Componts/BatchSpine`](assets/Componts/BatchSpine). Other first-party components remain available under GPL-3.0. Purchasing BatchSpine grants no closed-source distribution rights for those components. |

### License notices

1. Distributing a derivative work covered by GPL-3.0 requires complying with its licensing and Corresponding Source obligations or obtaining a separate commercial license that covers the components used.
2. The Cocos Store BatchSpine license covers integration into games or applications developed by the buyer. The buyer may not resell or publicly redistribute the source code obtained under that commercial license. See the [Cocos Store product listing](https://store.cocos.com/app/detail/8799) for the applicable terms.

## Module overview

The tables group modules by their primary purpose. The detailed sections follow the original module order.

### Performance optimizations

Batching, viewport culling, list virtualization, and techniques that reduce allocations.

| Module | Directory | Example | Purpose |
| --- | --- | --- | --- |
| Spine batching | `assets/Componts/BatchSpine/spine-batch` | `demo/SpineTest.scene` | CPU batching and GPU instancing |
| Scroll list batching | `assets/BatchScrollView` | `BatchScrollView.scene` | Separate images and text to reduce draw calls |
| Virtual scroll list | `assets/VScrollView` | `Sences/VScrollViewTest.scene` | Reuse visible cells and separate render layers |
| Label batching | `assets/ViewBatch` | — | Move UI labels into a shared layer |
| Rectangular clipping | `assets/Componts/Sprite/RectMask` | `RectMask.scene` | Adjust vertices and UVs to clip sprites without stencil state changes |
| Shared TiledMap culling | `assets/Componts/TiledMap` | — | Reuse the first layer's viewport culling bounds |
| Multi-atlas sprite batching | `assets/Componts/Sprite/MultiTexture_Sprite` | `MultiTexture2d.ts` | Batch sprites from different atlases to reduce draw calls |
| Sprite without vertex color | `assets/Componts/Sprite/NoColorSprite` | `NoColorSprite.ts` | Remove the color attribute to reduce calculations |
| 2D cross-parent sorting | `assets/Componts/Sort2D` | See the module notes | Hook `Batcher2D.walk` for cross-parent 2D sorting and layered batching |
| Performance notes | `assets/Knowledge` | — | Allocation-free coordinate keys and engine issues involving Widget and nine-sliced sprites |

### UI components

Attach these components to scene nodes.

| Module | Directory | Example | Purpose |
| --- | --- | --- | --- |
| Circular avatar mask | `assets/HeadShader` | — | Shader-based circular clipping with adjustable radius and feathering |
| Expandable panel | `assets/Componts/ExpandablePanel` | See the module README | Resize the root and reveal content through a mask |
| Progress slider | `assets/Componts/Slider` | `SliderProgress_Horizontal.prefab` | Horizontal or vertical slider with step sizes and editor preview |
| Tab switching | `assets/Componts/Toggle` | — | Custom toggles with a hook to block a pending switch |
| Bitmap fonts | `assets/Componts/BitmapFont` | — | Apply a `LabelAtlas` to a `Label` |

### Standalone systems

These modules include their own data and example scenes.

| Module | Directory | Example | Purpose |
| --- | --- | --- | --- |
| JPS pathfinding | `assets/JPS` | `JPS.scene` | Jump Point Search with a binary min-heap for the open list |
| Notification badges | `assets/RedPoint` | `RedPoint.scene` | Tree of red-dot badges whose counts roll up to parent nodes |

### Common utilities

Engine prototype extensions, vector and coordinate helpers, and server timekeeping.

| Module | Directory or file | Example | Purpose |
| --- | --- | --- | --- |
| Engine extensions | `assets/CocosExtends.ts` | — | Common `Node` and Spine prototype methods |
| General utilities | `assets/Utils` | — | Vector conversions, coordinate packing, and a server clock |

---

## 1. JPS pathfinding and binary min-heap

Jump Point Search finds paths on a grid. The open list uses `MinHeap`, with a comparator that defines heap order. When a node's `f` score changes, the node is pushed again. Stale entries are discarded when popped.

| File | Responsibility |
| --- | --- |
| `JPS.ts` | Pathfinding entry point `StartFindPath` |
| `MinHeap.ts` | General-purpose binary min-heap with O(log n) `push` and `pop` |
| `JpsNode.ts` | Search node, `g` / `h` / `f` scores, and parent node |
| `JPSUtils.ts` | Eight movement directions, with a cost of 10 for cardinal moves and 14 for diagonal moves |
| `MapEditor.ts` | Example map with draggable start and end points and clickable obstacle cells |

```typescript
const path = jps.StartFindPath(startPos, endPos, blockPoints);
// Grid coordinates from start to finish, or an empty array if no path exists.
```

`MinHeap` can also serve as a priority queue elsewhere. `CoordUtils` in `assets/Utils/FrameWorkUtils.ts` provides an alternative for packing grid coordinates.

---

## 2. Spine batching

This module reduces draw calls when many Spine animations are on screen. The implementation lives in `assets/Componts/BatchSpine/spine-batch`. [Module README](assets/Componts/BatchSpine/spine-batch/README.md)

1. **Standalone CPU batching.** Replace `sp.Skeleton` with `BatchedSpine` and enable `enableBatchTest`. Adjacent Spine instances that share an atlas and material are batched together. This mode supports `Mask` and real-time animation.
2. **GPU instancing.** Attach `InstancedSpineBatch` to the parent and use `shader/instanced-spine.mtl` as its material. Use `BatchedSpine` on the children and set their animation cache mode to `SHARED_CACHE`. Environments without instancing support fall back to CPU batching.

Use `InstancedSpineBatch` with cached animation and a node hierarchy free of `Mask` components along the rendering path. Use standalone CPU batching when you need masking or real-time skeleton animation.

Example scene at `assets/Componts/BatchSpine/spine-batch/demo/SpineTest.scene`.

---

## 3. Scroll list batching

Attach `BatchScrollView` to the node that has `ScrollView`. The editor menu entry is `UI/BatchScrollView`.

At startup, the component moves item images to the sibling node `followContent` and keeps text in the original content node. Drawing the image nodes consecutively lets the engine batch them. During scrolling, `followContent` tracks the world position of the content node.

- The default content path is `view/content`.
- The component automatically registers its callback in `ScrollView.scrollEvents`.
- Call `RenderFollowContent()` to rebuild the split after changing the item structure.

---

## 4. Virtual scroll list

`LoopList` creates cells near the visible area and recycles their display nodes as they leave the viewport. `RenderAlternative` can move labels and sprites into a shared render layer for further batching.

```typescript
const list = LoopList.ins<IData>("Mail");
await list.init(this.scrollView, this.renderLayer, 18);
list.initData(data, this.showPrefab, size(600, 80), v2(0.5, 0.5));
```

| Method | Purpose |
| --- | --- |
| `init(scrollView, renderLayer, cellMaxNum)` | Bind the scroll view. A suggested `cellMaxNum` is twice the maximum number of visible cells plus two. |
| `initData(data, prefab, size, anchor)` | Load the data and create cells. |
| `pushDatas` / `insertData` / `removeData` | Append, insert, or remove items. |

Display nodes extend `ShowNode`. Update their content in `initShow` and release references in `onRecircle`. Attach `RenderAlternative` to the relevant renderer when separating render layers.

With `cellMaxNum` enabled, use a single row or column. Keep `scaleX` and `scaleY` equal on the parents of nodes managed by the rendering proxy.

Example at `assets/VScrollView/Sences/TestLoop.ts`.

---

## 5. Label batching

Attach `RenderLabelSplice` from `assets/ViewBatch` to the UI root. It moves descendant `Label` nodes into `LabelContent` so they render consecutively and can be batched.

| Property or component | Purpose |
| --- | --- |
| `isAutoOpen` | Collect labels automatically in `onLoad`. |
| `LayerUpTo` | Insert `LabelContent` as a sibling of the selected node. |
| `LabelSpliceItem.Ignore` | Exclude the node and its descendants. |
| `GroupLabels` | Put the moved labels in a group named after the current node. |
| `cosplay_AND_SkipChild` | Move the node as a text node even without a `Label`, and skip its descendants. |

Call `Refresh()` after adding or removing nodes at runtime. Set `Ignore` and `GroupLabels` before moving labels because the component only assigns groups during the initial move.

---

## 6. Rectangular clipping

`RectClippedSprite` extends `Sprite` and adjusts four vertex positions and UV coordinates before submitting geometry to the GPU. It draws the area where the sprite intersects the viewport. Clipping works without a `Mask`, so entering and leaving the viewport avoids stencil state changes that could split a batch.

This project uses `RectClippedSprite_V2` with Creator **3.5.2**. `RectClippedSprite` targets 3.8.8. The 3.5.2 Simple assembler stores two opposite corners in local space, with the upper-right corner at the last entry in `data`. The 3.8.8 assembler stores four local vertices, with the upper-right corner at `data[3]`.

| File | Responsibility |
| --- | --- |
| `RectClippedSprite_V2.ts` | The clipping component used by this project on 3.5.2 |
| `RectClippedSprite.ts` | The clipping component for 3.8.8 |
| `技术.md` | Vertex layout, UV interpolation, and a worked example |

1. Keep the `ScrollView → View → Content` hierarchy.
2. Replace the sprite you want to clip with `RectClippedSprite_V2`, set its type to **Simple**, and drag the View's `UITransform` into `viewport`. Multiple sprites can share the same View.
3. Remove `Mask` from the View.

The component skips draw submission when the sprite is entirely outside the viewport. It clips only its own sprite. Handle labels, children, and hit areas separately. Use viewport-aligned nodes with positive X and Y scale. The calculation assumes zero rotation and skew. [Technical notes](assets/Componts/Sprite/RectMask/Scritps/技术.md)

Example scene at `assets/Componts/Sprite/RectMask/RectMask.scene`.

---

## 7. Shared TiledMap culling

`ShareCullingTiledMap` extends the engine's `TiledMap` and uses `ShareCullingTiledLayer` for its layers. The first layer calculates viewport culling, and the remaining layers reuse its `_cullingRect`.

The inspector option **按完整图层尺寸剔除** controls which bounds the first layer uses.

- **Off** uses the bounds of the tiles present in the first layer.
- **On** uses the full width and height of the first layer, so empty space around its edges does not cull tiles in other layers.

The layers that share culling need matching dimensions, offsets, and transforms. Toggling the setting invalidates the viewport cache and recalculates the culling bounds. [Source on the Cocos forum](https://forum.cocos.org/t/topic/134525)

---

## 8. Notification badges

The badge tree uses paths such as `Main.Mail.System`. Calling `SetValue` or `AddValue` on a leaf propagates its count up through the parent nodes. UI components bind to the paths they display.

1. Add the path to the enum in `RedPointConst`.
2. Add the path to `RedPointSystem.RedPointTreeList`. Use `Main` as the root.
3. Attach `RedPointCom` to display a count or `RedPointLeafCom` to show a red dot. Select the corresponding path in the inspector.
4. Update counts from your application code.

```typescript
RedPointSystem.Init();
RedPointSystem.SetValue(RedPointConst.mailSystem, 3);
RedPointSystem.AddValue(RedPointConst.mailAllianceAward, 1);
```

Badges appear for counts above zero. `RedPointCom` displays `99+` for counts greater than 99. [Configuration reference](assets/RedPoint/RedPoint.md)

---

## 9. Circular avatar mask

Attach `CircleMaskShader` to a node with `Sprite` to preview the mask in the editor. The material uses `mask.effect` and `mask.mtl`.

| Property | Meaning |
| --- | --- |
| `radius` | Circle radius from 0 to 1 |
| `feather` | Edge feathering |
| `centerX` / `centerY` | Circle center, each defaulting to 0.5 |

The component writes these parameters to the material instance in `start` and `onEnable`. After replacing the image or changing its dimensions, re-enable the node or update the material again manually.

---

## 10. Expandable panel

`ExpandablePanel` changes the root node's width or height. A rectangular `Mask` on the Viewport progressively reveals the items, which retain their size and their own `active` state. The component deactivates the Viewport when collapse finishes. The editor menu entry is `自定义组件/UI/ExpandablePanel（伸缩面板）`.

The default duration is 0.35 seconds. Expansion uses cubic-out easing, and collapse uses cubic-in-out. The component handles expansion and collapse only. Add scrolling separately if needed.

| Direction | Anchor | Effect |
| --- | --- | --- |
| Horizontal | `anchorX = 0` | Keep the left edge fixed and expand right |
| Horizontal | `anchorX = 1` | Keep the right edge fixed and expand left |
| Vertical | `anchorY = 1` | Keep the top edge fixed and expand down |
| Vertical | `anchorY = 0` | Keep the bottom edge fixed and expand up |

```typescript
const panel = this.node.getComponent(ExpandablePanel);
await panel.expand();
await panel.collapse();
await panel.setExpanded(true, false); // Skip the animation and still run callbacks.
await panel.toggle();
```

`expand`, `collapse`, `setExpanded`, and `toggle` return `Promise<boolean>`. They return `false` if the component is busy, the operation is canceled, or an awaited callback fails. [Node setup, states, and callback order](assets/Componts/ExpandablePanel/README.md)

---

## 11. Progress slider

`SliderProgress` displays progress using a track, fill bar, and handle. It supports horizontal and vertical layouts. Adjust `value` in the editor to preview the result. The component emits callbacks only at runtime. The example prefab is `assets/Componts/Slider/SliderProgress_Horizontal.prefab`.

| Property | Purpose |
| --- | --- |
| `minValue` / `maxValue` | Value range |
| `step` | Step size. Use `0` for continuous values. |
| `precision` | Decimal places in callback values. Use `0` for integers or `-1` for unrounded values. |
| `direction` | `Horizontal` or `Vertical` |

Click or press the track to set the value, or drag the handle. Register a callback to respond to value changes.

```typescript
slider.onValueChanged = (val: number) => { /* Multiple callbacks can be registered. */ };
slider.value = 0.5;
```

The fill and handle positions are calculated from the center of the track. Set the track anchor to the center.

---

## 12. Tab switching

Attach `CustomToggleContainer` to the parent and `CustomToggle` to each tab node. Assign nodes for the normal and selected states. Put `pageContents` in the same order as the child toggles. Selecting a tab activates its corresponding page only.

- `defaultIndex` selects the initial tab.
- `beforeCheckEvents` runs before switching. Call `setTogglePermission(false)` inside the callback to block the switch.
- `checkedEvents` fires when the selection changes and receives the new index.
- `selectToggle(index, force)` bypasses the check when `force` is `true`.

Selecting the active tab again produces no additional event.

---

## 13. Bitmap fonts

Attach `Core_BitmapFont` to a node with `Label`. In `start`, it applies `LabelAtlas`, font size, `spacingX`, and `Overflow`. With `Overflow` set to `SHRINK`, the editor exposes `lineHeight`, and the component sets the `UITransform` height to that value.

---

## 14. Engine extensions

`assets/CocosExtends.ts` adds methods to engine prototypes at runtime. Application scripts can call them directly.

| API | Purpose |
| --- | --- |
| `node.getOrAddComponent(Type)` | Return the existing component or add it with `addComponent`. |
| `node.getChildByName_Component(name, Type)` | Find a child by name and get or add its component. Return `null` if the child is missing. |
| `skeleton.safeSetSkeletonData(data)` | Deactivate the skeleton and clear its old render data before replacing `SkeletonData` to prevent swap errors. |
| `myInfo` / `myWarn` / `myError` | Debug logging that preserves the original call stack in `DEBUG` builds. |

---

## 15. General utilities

These utilities live in `assets/Utils`.

**FrameWorkUtils.ts**

- `VecoUtils.v2ToV3` and `v3ToV2` convert vectors. Pass an `out` object to reuse it and avoid allocations.
- `CoordUtils.packCoord32`, `unpackX32`, and `unpackY32` work with two coordinates packed into one `int32`. X uses the high 16 bits and Y the low 16 bits. Each coordinate ranges from −32,768 to 32,767.

**ServerClock.ts**

Synchronize the clock to server time. It then advances using `performance.now()`, so players changing their device clock cannot cause it to jump.

```typescript
gameServerClock.sync(serverTimestamp);
const now = gameServerClock.now();
isServerMessageExpired(messageServerTime, currentServerTime);
```

Timestamps may be numbers or strings. Invalid timestamps are treated as unexpired for compatibility with older messages that omit server time. The default validity window is `BOOST_MESSAGE_VALIDITY_MS`, which is 10 seconds.

---

## 16. Performance notes

Avoid building string keys like ``${x}_${y}`` for `Map` lookups in `update`, pathfinding, and collision detection. For typical maps, use `CoordUtils.packCoord32`. The performance note also covers very large maps, fixed-length arrays, and 16-bit integers. [Coordinate key performance note](assets/Knowledge/map_key_拼接性能优化.md)

## 17. Multi-atlas sprite batching

The implementation adds conditional checks to the vertex calculations, so the performance benefit depends on the workload. Consider it when a single atlas causes a large increase in draw calls.

## 18. Sprite without vertex color

The performance impact is still undetermined. Initial measurements showed little difference. [Source on the Cocos forum](https://forum.cocos.org/t/topic/135235)

---

## 19. 2D cross-parent sorting (Sort2D)

`assets/Componts/Sort2D` targets Cocos Creator **3.5.2** (Web and mini-game JS render pipelines). It hooks `Batcher2D.prototype.walk` at runtime to support cross-parent 2D draw-order interleaving and layered batching without modifying engine source code.

| File | Responsibility |
| --- | --- |
| `SortingScope2D.ts` | Attach to a world or combat container root to bound the sorting scope and flush its sorted queue when traversal ends |
| `Sorting2D.ts` | Attach to nodes that need cross-parent ordering or layered batching using `sortingLayer` and `sortingOrder` |
| `sorting2d_notes.md` | Layer layout examples, pitfalls, batching tips, and a pre-release checklist |

The combined key is `sortingLayer * 100000 + sortingOrder`, with traversal order preserved as a stable tie-breaker. Nested `Sorting2D` descendants (such as a character's shadow or HP bar) detach into their own layer while preserving parent `UIOpacity`.

```typescript
// 2.5D Y-axis occlusion (update when the node moves)
sorting2D.sortingOrder = -Math.round(this.node.worldPosition.y);
```

Always pair `Sorting2D` with a `SortingScope2D` container so sorted nodes do not render over outer UI. Do not sort across a `Mask`. Sorting affects render order only, not touch hit-testing, and the hook runs only at runtime (`!EDITOR`). [Usage notes](assets/Componts/Sort2D/sorting2d_notes.md)
