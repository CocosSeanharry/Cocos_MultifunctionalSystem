/*
 * AnimatedImageDemo - Avatar-style animated image showcase.
 *
 * Displays a fixed-size "avatar" that switches between remote images of different
 * formats (PNG / JPG / GIF / APNG) via on-screen buttons.  All formats go
 * through AnimatedImage in REMOTE mode — static images are supported too.
 *
 * Control buttons: Play/Pause, Restart, Loop, Rate+, Rate-
 */

import {
    _decorator,
    builtinResMgr,
    Button,
    Color,
    Component,
    Label,
    Node,
    Sprite,
    SpriteFrame,
    UITransform,
} from 'cc';
import { AnimatedImage } from './AnimatedImage';
import { AnimatedImagePlayer } from './AnimatedImagePlayer';
import { toBytes } from './bytes';
import { sniffMime } from './mime-sniff';

const { ccclass, property } = _decorator;

const AVATAR_SIZE = 200;

@ccclass('AnimatedImageDemo')
export class AnimatedImageDemo extends Component {
    @property({ tooltip: 'Loop the animation.' })
    public loop = true;

    @property({ tooltip: 'Force the built-in JS decoder instead of the native decoder.' })
    public forceBuiltinDecoder = false;

    public pngURL = 'https://ctztest-1306932836.cos.ap-guangzhou.myqcloud.com/PNG_transparency_demonstration_1.png';
    public jpgURL = 'https://ctztest-1306932836.cos.ap-guangzhou.myqcloud.com/Example.jpg';
    public gifURL = 'https://ctztest-1306932836.cos.ap-guangzhou.myqcloud.com/Loading_icon.gif';
    public apngURL = 'https://p6.hellobixin.com/bx-user/495a7aa303a3443c90bfc3ee7549a3d8.png';
    public apng2URL = 'https://ctztest-1306932836.cos.ap-guangzhou.myqcloud.com/Animated_PNG_example_bouncing_beach_ball.png';
    public compareURLs: string[] = [
        'https://p6.hellobixin.com/bx-user/cd372589bb394cd29825232664a9df3b.png',
        'https://p6.hellobixin.com/bx-user/495a7aa303a3443c90bfc3ee7549a3d8.png',
        'https://p6.hellobixin.com/bx-user/9e7ee9bc3a6e427988b0ee6e50052b56.png',
        'https://p6.hellobixin.com/bx-user/c7acc39d919b45a89b5b2978783b481e.gif',
    ];

    private _animatedImage: AnimatedImage | null = null;
    private _avatarNode: Node | null = null;
    private _avatarBgNode: Node | null = null;
    private _statusNode: Node | null = null;
    private _label: Label | null = null;
    private _builtinBtnNode: Node | null = null;
    private _builtinBtnLabel: Label | null = null;
    private _formatBtnNodes: Node[] = [];
    private _controlBtnNodes: Node[] = [];
    private _loopBtnLabel: Label | null = null;
    private _avatars: { label: string; url: string }[] = [];
    private _activeIndex = 0;
    private _rate = 1;
    private _previousForceBuiltin = false;
    private _compareVisible = false;
    private _compareToken = 0;
    private _compareCells: { node: Node; ai: AnimatedImage; label: Label }[] = [];
    private _totalLabel: Label | null = null;
    private _totalNode: Node | null = null;

    public start (): void {
        if (!AnimatedImage || !AnimatedImagePlayer) {
            console.error(
                '[AnimatedImageDemo] AnimatedImage is missing from cc. Enable animated-image in '
                + 'Project Settings > Feature Cropping, recompile the custom engine, then restart Creator.',
            );
            return;
        }

        this._avatars = [
            { label: 'PNG',  url: this.pngURL },
            { label: 'JPG',  url: this.jpgURL },
            { label: 'GIF',  url: this.gifURL },
            { label: 'APNG',  url: this.apngURL },
            { label: 'APNG2', url: this.apng2URL },
        ].filter(e => !!e.url);

        if (this._avatars.length === 0) {
            console.warn('[AnimatedImageDemo] No URLs configured. Fill in at least one URL in the Inspector.');
            return;
        }

        this._previousForceBuiltin = AnimatedImagePlayer.forceBuiltinDecoder;
        this._buildAvatar();
        this._buildFormatButtons();
        this._buildControlButtons();
        this._buildBuiltinButton();
        this._buildLabel();
        this._loadAvatar(0);
    }

    public update (): void {
        this._refreshLabel();
    }

    public onDestroy (): void {
        AnimatedImagePlayer.forceBuiltinDecoder = this._previousForceBuiltin;

        if (this._avatarBgNode && this._avatarBgNode.isValid) this._avatarBgNode.destroy();
        if (this._avatarNode && this._avatarNode.isValid) this._avatarNode.destroy();
        if (this._statusNode && this._statusNode.isValid) this._statusNode.destroy();
        if (this._builtinBtnNode && this._builtinBtnNode.isValid) this._builtinBtnNode.destroy();
        for (const n of this._formatBtnNodes) {
            if (n && n.isValid) n.destroy();
        }
        for (const n of this._controlBtnNodes) {
            if (n && n.isValid) n.destroy();
        }

        for (const c of this._compareCells) {
            if (c.node && c.node.isValid) c.node.destroy();
        }
        if (this._totalNode && this._totalNode.isValid) this._totalNode.destroy();

        this._avatarNode = null;
        this._avatarBgNode = null;
        this._statusNode = null;
        this._builtinBtnNode = null;
        this._builtinBtnLabel = null;
        this._loopBtnLabel = null;
        this._formatBtnNodes.length = 0;
        this._controlBtnNodes.length = 0;
        this._compareCells.length = 0;
        this._totalLabel = null;
        this._totalNode = null;
        this._label = null;
        this._animatedImage = null;
    }

    // ---- build UI ----

    private _buildAvatar (): void {
        // 蓝色背景：放在图片节点后面，透明区域透出蓝色
        const bgNode = new Node('AvatarBG');
        bgNode.parent = this.node;
        bgNode.layer = this.node.layer;
        bgNode.setPosition(0, 80, 0);
        bgNode.setSiblingIndex(0);
        const bgTransform = bgNode.addComponent(UITransform);
        bgTransform.setContentSize(AVATAR_SIZE, AVATAR_SIZE);
        const bgSprite = bgNode.addComponent(Sprite);
        bgSprite.sizeMode = Sprite.SizeMode.CUSTOM;
        bgSprite.color = new Color(0, 120, 255, 255);
        this._avatarBgNode = bgNode;

        const node = new Node('AvatarSprite');
        node.parent = this.node;
        node.layer = this.node.layer;
        node.setPosition(0, 80, 0);

        const transform = node.addComponent(UITransform);
        transform.setContentSize(AVATAR_SIZE, AVATAR_SIZE);

        const sprite = node.addComponent(Sprite);
        sprite.sizeMode = Sprite.SizeMode.CUSTOM;

        const animatedImage = node.addComponent(AnimatedImage);
        animatedImage.playOnAwake = true;
        animatedImage.loop = this.loop;
        animatedImage.playbackRate = this._rate;
        animatedImage.sourceType = AnimatedImage.SourceType.REMOTE;

        this._avatarNode = node;
        this._animatedImage = animatedImage;
    }

    private _buildFormatButtons (): void {
        const btnWidth = 100;
        const gap = 10;
        const total = this._avatars.length;
        const rowWidth = total * btnWidth + (total - 1) * gap;
        const startX = -rowWidth / 2 + btnWidth / 2;
        const y = -80;

        for (let i = 0; i < total; i++) {
            const entry = this._avatars[i];
            const btnNode = this._createButton(
                `Btn_${entry.label}`,
                startX + i * (btnWidth + gap),
                y,
                btnWidth,
                44,
                entry.label,
            );
            btnNode.on(Button.EventType.CLICK, () => this._loadAvatar(i), this);
            this._formatBtnNodes.push(btnNode);
        }
    }

    private _buildControlButtons (): void {
        const controls = [
            { label: 'Play/Pause', handler: (): void => this._togglePlayPause() },
            { label: 'Restart',    handler: (): void => this._restart() },
            { label: `Loop: ${this.loop ? 'ON' : 'OFF'}`, handler: (): void => this._toggleLoop() },
            { label: 'Rate+',     handler: (): void => this._changeRate(0.25) },
            { label: 'Rate-',     handler: (): void => this._changeRate(-0.25) },
            { label: '四图对比',  handler: (): void => this._toggleCompare() },
        ];

        const btnWidth = 100;
        const gap = 10;
        const total = controls.length;
        const rowWidth = total * btnWidth + (total - 1) * gap;
        const startX = -rowWidth / 2 + btnWidth / 2;
        const y = -130;

        for (let i = 0; i < total; i++) {
            const ctrl = controls[i];
            const btnNode = this._createButton(
                `Ctrl_${ctrl.label}`,
                startX + i * (btnWidth + gap),
                y,
                btnWidth,
                44,
                ctrl.label,
            );
            btnNode.on(Button.EventType.CLICK, ctrl.handler, this);
            this._controlBtnNodes.push(btnNode);

            if (i === 2) {
                const labelNode = btnNode.children[0];
                if (labelNode) {
                    this._loopBtnLabel = labelNode.getComponent(Label);
                }
            }
        }
    }

    private _buildBuiltinButton (): void {
        const btnNode = this._createButton(
            'BuiltinDecoderBtn',
            0,
            -185,
            260,
            44,
            this.forceBuiltinDecoder ? 'BuiltinDecoder: ON' : 'BuiltinDecoder: OFF',
        );
        btnNode.on(Button.EventType.CLICK, this._onBuiltinBtnClick, this);
        this._builtinBtnNode = btnNode;

        const labelNode = btnNode.children[0];
        if (labelNode) {
            this._builtinBtnLabel = labelNode.getComponent(Label);
        }
    }

    private _buildLabel (): void {
        const node = new Node('StatusLabel');
        node.parent = this.node;
        node.layer = this.node.layer;
        node.setPosition(0, -245, 0);

        const transform = node.addComponent(UITransform);
        transform.setContentSize(720, 100);

        const label = node.addComponent(Label);
        label.color = new Color(255, 255, 255, 255);
        label.fontSize = 18;
        label.lineHeight = 24;

        this._statusNode = node;
        this._label = label;
    }

    private _createButton (name: string, x: number, y: number, w: number, h: number, text: string): Node {
        const btnNode = new Node(name);
        btnNode.parent = this.node;
        btnNode.layer = this.node.layer;
        btnNode.setPosition(x, y, 0);

        const transform = btnNode.addComponent(UITransform);
        transform.setContentSize(w, h);

        const sprite = btnNode.addComponent(Sprite);
        sprite.spriteFrame = builtinResMgr.get<SpriteFrame>('ui-sprite-frame');
        sprite.color = new Color(80, 80, 80, 200);
        sprite.sizeMode = Sprite.SizeMode.CUSTOM;

        const labelNode = new Node('Label');
        labelNode.parent = btnNode;
        labelNode.layer = this.node.layer;
        const lt = labelNode.addComponent(UITransform);
        lt.setContentSize(w, h);
        const lc = labelNode.addComponent(Label);
        lc.color = new Color(255, 255, 255, 255);
        lc.fontSize = 20;
        lc.lineHeight = h;
        lc.horizontalAlign = Label.HorizontalAlign.CENTER;
        lc.verticalAlign = Label.VerticalAlign.CENTER;
        lc.string = text;

        const btn = btnNode.addComponent(Button);
        btn.transition = Button.Transition.COLOR;
        btn.normalColor = new Color(80, 80, 80, 200);
        btn.hoverColor = new Color(120, 120, 120, 220);
        btn.pressedColor = new Color(50, 50, 50, 255);

        return btnNode;
    }

    // ---- logic ----

    private _loadAvatar (index: number): void {
        const ai = this._animatedImage;
        if (!ai) return;

        this._activeIndex = index;
        const entry = this._avatars[index];

        AnimatedImagePlayer.forceBuiltinDecoder = this.forceBuiltinDecoder;
        ai.loop = this.loop;
        ai.playbackRate = this._rate;
        ai.remoteURL = '';
        ai.sourceType = AnimatedImage.SourceType.REMOTE;
        ai.remoteURL = entry.url;

        this._highlightActiveButton();

        console.log(
            `[AnimatedImageDemo] Loading ${entry.label}: ${entry.url}, `
            + `builtinDecoder=${this.forceBuiltinDecoder}`,
        );
    }

    private _highlightActiveButton (): void {
        for (let i = 0; i < this._formatBtnNodes.length; i++) {
            const btn = this._formatBtnNodes[i].getComponent(Button);
            if (!btn) continue;
            const isActive = i === this._activeIndex;
            const c = isActive ? new Color(40, 120, 200, 255) : new Color(80, 80, 80, 200);
            btn.normalColor = c;
            const sprite = this._formatBtnNodes[i].getComponent(Sprite);
            if (sprite) sprite.color = c;
        }
    }

    private _togglePlayPause (): void {
        const ai = this._animatedImage;
        if (ai) {
            ai.isPlaying ? ai.pause() : ai.play();
        }
    }

    private _restart (): void {
        const ai = this._animatedImage;
        if (ai) {
            ai.stop();
            ai.play();
        }
    }

    private _toggleLoop (): void {
        this.loop = !this.loop;
        const ai = this._animatedImage;
        if (ai) ai.loop = this.loop;
        if (this._loopBtnLabel) {
            this._loopBtnLabel.string = `Loop: ${this.loop ? 'ON' : 'OFF'}`;
        }
    }

    private _changeRate (delta: number): void {
        this._rate = Math.min(10, Math.max(0, this._rate + delta));
        const ai = this._animatedImage;
        if (ai) ai.playbackRate = this._rate;
    }

    private _onBuiltinBtnClick (): void {
        this.forceBuiltinDecoder = !this.forceBuiltinDecoder;
        if (this._builtinBtnLabel) {
            this._builtinBtnLabel.string = this.forceBuiltinDecoder
                ? 'BuiltinDecoder: ON'
                : 'BuiltinDecoder: OFF';
        }
        this._loadAvatar(this._activeIndex);
    }

    private _refreshLabel (): void {
        if (!this._label) return;

        const ai = this._animatedImage;
        const entry = this._avatars[this._activeIndex];
        const decoder = this.forceBuiltinDecoder ? 'builtin (forced)' : 'native if available';
        const frame = ai && ai.frameCount > 0
            ? `${ai.currentFrame + 1}/${ai.frameCount}`
            : '-/-';
        const state = ai
            ? ai.isPlaying ? 'playing' : 'paused/stopped'
            : 'no player';

        this._label.string = `Avatar demo — ${entry.label}\n`
            + `decoder: ${decoder}   frame: ${frame}   state: ${state}\n`
            + `loop: ${this.loop}   rate: ${this._rate.toFixed(2)}`;
    }

    // ---- 四图对比（简化：格子直接挂在 Demo 根节点下，与头像同结构）----

    private _toggleCompare (): void {
        this._compareVisible = !this._compareVisible;
        if (this._compareVisible) {
            this._showCompare();
        } else {
            this._hideCompare();
        }
    }

    private _showCompare (): void {
        if (this._avatarNode) this._avatarNode.active = false;
        if (this._avatarBgNode) this._avatarBgNode.active = false;
        if (this._builtinBtnNode) this._builtinBtnNode.active = false;
        if (this._statusNode) this._statusNode.active = false;
        for (const n of this._formatBtnNodes) n.active = false;
        for (const n of this._controlBtnNodes) n.active = false;

        if (this._compareCells.length === 0) {
            this._buildCompareCells();
        }
        for (const c of this._compareCells) {
            c.node.active = true;
        }
        if (this._totalNode) this._totalNode.active = true;

        void this._runCompare();
    }

    private _hideCompare (): void {
        this._compareToken++;
        for (const c of this._compareCells) {
            c.node.active = false;
        }
        if (this._totalNode) this._totalNode.active = false;

        if (this._avatarNode) this._avatarNode.active = true;
        if (this._avatarBgNode) this._avatarBgNode.active = true;
        if (this._builtinBtnNode) this._builtinBtnNode.active = true;
        if (this._statusNode) this._statusNode.active = true;
        for (const n of this._formatBtnNodes) n.active = true;
        for (const n of this._controlBtnNodes) n.active = true;
    }

    private _buildCompareCells (): void {
        const positions: [number, number][] = [[-88, 62], [88, 62], [-88, -62], [88, -62]];

        for (let i = 0; i < this.compareURLs.length; i++) {
            const cell = new Node(`CmpCell_${i}`);
            cell.parent = this.node;
            cell.layer = this.node.layer;
            cell.setPosition(positions[i][0], positions[i][1], 0);
            cell.active = false;

            const imgNode = new Node('CmpImg');
            imgNode.parent = cell;
            imgNode.layer = this.node.layer;
            const imgTransform = imgNode.addComponent(UITransform);
            imgTransform.setContentSize(100, 100);
            const sprite = imgNode.addComponent(Sprite);
            sprite.sizeMode = Sprite.SizeMode.CUSTOM;
            // 与 Avatar 相同的 AnimatedImage 组件，下载 + 显示 + 播放走已验证的路径
            const ai = imgNode.addComponent(AnimatedImage);
            ai.playOnAwake = true;
            ai.loop = true;
            ai.sourceType = AnimatedImage.SourceType.REMOTE;

            const labelNode = this._createTextNode('CmpLabel', 0, -70, `#${i + 1} 等待…`, 13);
            labelNode.parent = cell;

            this._compareCells.push({ node: cell, ai, label: labelNode.getComponent(Label)! });
        }

        const total = this._createTextNode('CompareTotal', 0, -190, '总解析: --', 16);
        total.parent = this.node;
        total.active = false;
        this._totalLabel = total.getComponent(Label);
        this._totalNode = total;
    }

    private async _runCompare (): Promise<void> {
        const token = ++this._compareToken;
        let totalParse = 0;
        const wall0 = this._now();

        for (let i = 0; i < this.compareURLs.length; i++) {
            if (token !== this._compareToken) return;
            const cell = this._compareCells[i];
            if (!cell) continue;

            const url = this.compareURLs[i];
            cell.label.string = `#${i + 1} 下载中…`;
            const bytes = await this._downloadBytes(url);
            if (token !== this._compareToken) return;
            if (!bytes) {
                cell.label.string = `#${i + 1} 下载失败`;
                continue;
            }

            // 计时：解析（解码）耗时
            const mime = sniffMime(bytes);
            const t0 = this._now();
            let player: AnimatedImagePlayer | null = null;
            try {
                player = await AnimatedImagePlayer.create(bytes, mime);
            } catch (e) {
                console.warn(`[AnimatedImageDemo] #${i + 1} 解析失败 mime=${mime} bytes=${bytes.length} err=${String(e)}`);
                cell.label.string = `#${i + 1} 解析失败`;
                continue;
            }
            if (token !== this._compareToken) {
                if (player) player.destroy();
                return;
            }
            const parseMs = this._now() - t0;
            totalParse += parseMs;

            const w = player.width;
            const h = player.height;
            player.destroy();

            // 按图片宽高比预设显示框（100x100 内适配）
            const transform = cell.ai.node.getComponent(UITransform);
            if (transform && w > 0 && h > 0) {
                const scale = Math.min(100 / w, 100 / h);
                transform.setContentSize(w * scale, h * scale);
            }

            const kb = bytes.length / 1024;
            cell.label.string = `#${i + 1} ${kb.toFixed(1)}KB 解析${parseMs.toFixed(0)}ms`;

            // 展示与播放交给 AnimatedImage（与 Avatar 相同路径）
            cell.ai.sourceType = AnimatedImage.SourceType.REMOTE;
            cell.ai.remoteURL = url;
        }

        if (token !== this._compareToken) return;
        const wall = this._now() - wall0;
        if (this._totalLabel) {
            this._totalLabel.string = `总解析 ${totalParse.toFixed(0)}ms | 含下载 ${wall.toFixed(0)}ms`;
        }
    }

    private _downloadBytes (url: string): Promise<Uint8Array | null> {
        // 与 AnimatedImage 一致：Sud/微信壳优先用 wx.downloadFile 保住二进制，
        // 其 XHR 可能把二进制按 UTF-8 解码（不可恢复），导致字节被破坏。
        const wxApi = (globalThis as { wx?: any }).wx;
        if (wxApi && typeof wxApi.downloadFile === 'function') {
            return this._downloadBytesViaWx(url, wxApi);
        }
        return this._downloadBytesViaXhr(url);
    }

    private _downloadBytesViaWx (url: string, wxApi: any): Promise<Uint8Array | null> {
        return new Promise<Uint8Array | null>((resolve) => {
            wxApi.downloadFile({
                url,
                success: (res: any): void => {
                    if ((res.statusCode >= 200 && res.statusCode < 300) || res.statusCode === 0) {
                        const fs = typeof wxApi.getFileSystemManager === 'function' ? wxApi.getFileSystemManager() : null;
                        if (fs && typeof fs.readFile === 'function') {
                            fs.readFile({
                                filePath: res.tempFilePath,
                                success: (r: any): void => resolve(toBytes(r && r.data)),
                                fail: (): void => {
                                    console.warn(`[AnimatedImageDemo] wx.readFile failed for ${url}`);
                                    resolve(null);
                                },
                            });
                        } else {
                            console.warn('[AnimatedImageDemo] wx.getFileSystemManager unavailable, falling back to XHR');
                            this._downloadBytesViaXhr(url).then(resolve);
                        }
                    } else {
                        console.warn(`[AnimatedImageDemo] wx.downloadFile HTTP ${res.statusCode} for ${url}`);
                        resolve(null);
                    }
                },
                fail: (): void => {
                    console.warn(`[AnimatedImageDemo] wx.downloadFile failed for ${url}, falling back to XHR`);
                    this._downloadBytesViaXhr(url).then(resolve);
                },
            });
        });
    }

    private _downloadBytesViaXhr (url: string): Promise<Uint8Array | null> {
        return new Promise<Uint8Array | null>((resolve) => {
            const xhr = new XMLHttpRequest();
            xhr.open('GET', url, true);
            xhr.responseType = 'arraybuffer';
            xhr.onload = (): void => {
                if ((xhr.status >= 200 && xhr.status < 300) || xhr.status === 0) {
                    resolve(toBytes(xhr.response));
                } else {
                    console.warn(`[AnimatedImageDemo] HTTP ${xhr.status} for ${url}`);
                    resolve(null);
                }
            };
            xhr.onerror = (): void => {
                console.warn(`[AnimatedImageDemo] failed to download ${url}`);
                resolve(null);
            };
            xhr.send();
        });
    }

    private _createTextNode (name: string, x: number, y: number, text: string, fontSize: number): Node {
        const node = new Node(name);
        node.layer = this.node.layer;
        node.setPosition(x, y, 0);

        const transform = node.addComponent(UITransform);
        transform.setContentSize(320, 40);

        const label = node.addComponent(Label);
        label.string = text;
        label.fontSize = fontSize;
        label.lineHeight = fontSize + 6;
        label.horizontalAlign = Label.HorizontalAlign.CENTER;
        label.verticalAlign = Label.VerticalAlign.CENTER;

        return node;
    }

    private _now (): number {
        const p = (globalThis as { performance?: { now (): number } }).performance;
        return p ? p.now() : Date.now();
    }
}
