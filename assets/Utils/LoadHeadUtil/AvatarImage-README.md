# AvatarImage 使用示例

## 需要提供的文件

```text
assets/scripts/
├── animated-image/     # 整个目录
└── util/
    └── AvatarImage.ts
```

不需要提供 `.meta`，也不需要修改原来的 `Util.ts`。

## 显示普通头像

`avatarNode` 是实际用于显示玩家头像图片的节点，不是玩家预制体的根节点。
该节点应配置 `Sprite`、`UITransform` 和默认头像 `SpriteFrame`。

```typescript
import { AvatarImage } from '../scripts/util/AvatarImage';

// avatarNode：玩家头像对应的 Sprite 节点。
AvatarImage.getOrAdd(avatarNode).load({
    url: player.avatar,              // 普通玩家头像 URL，支持 JPG、PNG、GIF 和 APNG。
    limitSize: 100,                  // 头像显示区域的目标短边尺寸，图片会保持宽高比。
    deferAnimatedDecode: true,       // 动图延后并串行解码，减少多个头像同时加载造成的卡顿。
});
```

支持 JPG、PNG、GIF 和 APNG。`deferAnimatedDecode` 建议在游戏界面同时显示多个动图头像时开启，
可以让动图依次解码，减少进入游戏时的卡顿。



## 头像节点重置

列表项、座位或对象池节点复用时，需要清理当前头像引用：

```typescript
// 在实际显示头像的 Sprite 节点上获取 AvatarImage。
avatarNode.getComponent(AvatarImage)?.clear();
```

节点正常销毁时 `AvatarImage` 会自动清理，不需要重复调用。

## 游戏界面初始化后清理过期动图

游戏界面的玩家头像全部初始化完成后，需要清理已经不在本局游戏中的玩家动图缓存。

在 `GameView.init()` 最后调用：

```typescript
public init(params: { data: { players: PlayerData[] } }): void {
    // 其他游戏界面和玩家头像初始化逻辑

    this.pruneAnimatedAvatarCache(params.data.players);
}
```

清理方法：

```typescript
/**
 * 保留当前游戏玩家的普通头像和 NFT 头像，
 * 清理已经不在本局游戏中的 GIF/APNG 下载及解码缓存。
 */
private pruneAnimatedAvatarCache(players: PlayerData[]): void {
    const currentAvatarUrls = new Set<string>();

    players = players || [];
    for (let i = 0; i < players.length; i++) {
        const player = players[i];

        if (player.avatar) {
            currentAvatarUrls.add(player.avatar);
        }
    }

    AvatarImage.pruneAnimatedResources(currentAvatarUrls);
}
```


仍被大厅或过渡界面使用的头像不会立即销毁，会等最后一个头像节点调用 `clear()` 或被销毁后再释放。
