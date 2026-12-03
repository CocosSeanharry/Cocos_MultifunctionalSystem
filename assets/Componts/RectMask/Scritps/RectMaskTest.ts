import { _decorator, Component, Node, Sprite } from 'cc';
const { ccclass, property } = _decorator;

@ccclass('RectMaskTest')
export class RectMaskTest extends Component {

    @property(Sprite)
    sprite: Sprite = null;


    protected onLoad(): void {
        this.compareUV(this.sprite);
    }

    compareUV(sprite: Sprite) {
        const source = sprite.spriteFrame;
        if (!source) return;

        const frame = source.clone();

        // 排除翻转设置的影响
        frame.flipUVX = false;
        frame.flipUVY = false;

        const print = (rotated: boolean) => {
            frame.rotated = rotated;

            console.log(`${sprite.node.name}: rotated=${rotated}`);
            console.table(
                ['左下', '右下', '左上', '右上'].map((corner, i) => ({
                    corner,
                    u: frame.uv[i * 2],
                    v: frame.uv[i * 2 + 1],
                })),
            );
        };

        print(false);
        print(true);

        frame.destroy();
    }
}


