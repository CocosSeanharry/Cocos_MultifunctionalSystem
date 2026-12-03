import {
    _decorator,
    Component,
    isValid,
    Node,
    Sprite,
    SpriteFrame,
    UITransform,
} from 'cc';
import { AnimatedImagePlayer, AnimatedImagePlayerState } from './animated-image';
import { describeResponse, toBytes } from './animated-image/bytes';
import { sniffMime } from './animated-image/mime-sniff';

const { ccclass, requireComponent } = _decorator;

/**
 * AvatarImage 支持的远程头像格式。
 *
 * JPG/PNG 走静态图路径：同一个 URL 在全局只保留一份 Texture2D/SpriteFrame，
 * 不同头像节点通过引用计数共同使用该资源。
 *
 * GIF/APNG 走动图路径：相同 URL 且播放配置相同的头像共用一个播放器、SpriteFrame 与动态纹理。
 * 多个 Sprite 会显示同一播放进度，避免大厅、棋盘、结算等位置重复解码相同动图。
 */
type AvatarMime = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/apng';

/**
 * 一次网络下载得到的原始图片数据。
 *
 * 静态 JPG/PNG 不长期保存原始 bytes，最终缓存的是已经创建好的 GPU 纹理资源。
 * GIF/APNG 会按完整 URL 缓存原始 bytes，用于大厅、游戏、结算等顺序出现的多个界面
 * 复用同一份下载结果，避免重复发起网络请求。
 *
 * 动图原始 bytes 缓存用于“首次解码前”的网络复用；动图播放器创建成功后，会再进入下方的
 * 已解码动图共享资源缓存。后者复用完整解码帧和动态纹理，避免同 URL 重复解码。
 */
interface AvatarPayload {
    bytes: Uint8Array;
    mime: AvatarMime;
}

/**
 * 静态 JPG/PNG 的全局共享资源。
 *
 * 一个 URL 对应一个 StaticAvatarResource，其中 player、frame、Texture2D 的生命周期
 * 由静态缓存统一管理。任一 AvatarImage 只持有该资源的使用权，不能自行 destroy player，
 * 否则会导致其他正在显示相同头像的节点变为黑图。
 */
interface StaticAvatarResource {
    // 静态图也由 AnimatedImagePlayer 创建；只有显式清理空闲缓存时才允许销毁它。
    player: AnimatedImagePlayer;
    // 多个 Sprite 直接复用同一个 SpriteFrame，从而复用底层 Texture2D。
    frame: SpriteFrame;
    // 当前正在显示该头像的 AvatarImage 数量；大于 0 时绝不允许清理该资源。
    referenceCount: number;
}

/**
 * GIF/APNG 的全局共享播放资源。
 *
 * 同一个 URL、循环方式和播放倍率相同的动图只创建一个 AnimatedImagePlayer。该 player 的
 * Texture2D 每次更新后，所有引用 spriteFrame 的头像节点都会显示同一帧，因此可以同时满足：
 *
 * 1. 大厅、游戏、结算等顺序页面反复使用时不重复下载、不重复解码；
 * 2. 棋盘、玩家信息、结算列表等多个位置同时显示时不重复解码、不重复上传同一帧纹理；
 * 3. 每个节点仍可拥有自己的 UITransform、遮罩、NFT 外框和显示尺寸。
 *
 * users 记录当前绑定该资源的 AvatarImage。无论是 clearCache() 全量清理，还是 GameView 按当前
 * 玩家 URL 整理缓存，都只允许在 users 为空时销毁；只要仍有任一节点引用，就绝不强制销毁
 * player，避免其他节点出现黑图。
 *
 * tickOwner 是唯一负责调用 player.tick() 的组件。多个节点共享同一个 player 时，如果每个
 * AvatarImage 都调用 tick()，动画会按节点数量倍速播放，因此必须只保留一个驱动者。
 */
interface SharedAnimatedAvatarResource {
    // _animatedResources 中对应的完整 key，用于最后一个使用者释放时精确删除当前资源。
    cacheKey: string;
    url: string;
    player: AnimatedImagePlayer;
    loop: boolean;
    playbackRate: number;
    users: Set<AvatarImage>;
    tickOwner: AvatarImage | null;
    /**
     * 是否在最后一个使用者释放后销毁。
     *
     * GameView 进入对局后会按当前玩家头像 URL 整理缓存。若旧页面仍在显示一个已经离开房间玩家的
     * 头像，此时不能立即 destroy 共享 player，否则旧页面中引用同一 SpriteFrame 的节点会黑图；
     * 因此先设置本标记，等 users.size 变为 0 时再销毁完整解码帧、SpriteFrame 和动态纹理。
     */
    disposeWhenUnused: boolean;
}

/**
 * 远程头像加载参数。
 *
 * fallbackUrl 主要用于 NFT 富媒体头像加载失败时降级为普通头像；
 * limitSize 为头像显示区域的目标短边，未传时使用节点预制体原有宽度；
 * nftNode 只会在主 NFT 头像成功显示时激活，使用 fallbackUrl 时会自动隐藏。
 *
 * GIF/APNG 的共享缓存 key 还包含 loop 与 playbackRate：相同 URL、相同播放配置的多个头像
 * 会显示同步动画并共用一套解码帧/动态纹理；播放配置不同则自动创建独立共享资源，避免互相影响。
 */
export interface AvatarImageOptions {
    url: string;
    fallbackUrl?: string;
    limitSize?: number;
    nftNode?: Node;
    showNftFrame?: boolean;
    loop?: boolean;
    playbackRate?: number;
    /**
     * 为游戏进场场景准备的动图延后解码开关。
     *
     * 开启后会先显示头像节点预制体原有的默认 SpriteFrame；只有确认图片为 GIF/APNG 时，
     * 才将完整动图解码放入全局串行队列。JPG/PNG 不会被延后。
     */
    deferAnimatedDecode?: boolean;
}

/**
 * 远程头像加载结果。
 *
 * canceled 表示请求已经被更晚的一次 load()/clear()/节点销毁取代，并非网络错误；
 * usedFallback 表示主地址失败后，当前结果来自 fallbackUrl；
 * animated 表示最终显示的是 GIF/APNG，而不是静态 JPG/PNG。
 */
export interface AvatarImageLoadResult {
    success: boolean;
    canceled: boolean;
    usedFallback: boolean;
    url: string;
    animated?: boolean;
}

@ccclass('AvatarImage')
@requireComponent(Sprite)
export class AvatarImage extends Component {
    /**
     * GIF/APNG 原始帧数告警阈值。
     *
     * 超过该值只打印告警，仍会正常缓存和显示头像，不会截断动画或判定加载失败。
     * AvatarImage 不再按下载字节数、纹理大小、缓存数量、播放器数量或预估解码内存拒绝资源。
     */
    public static maxAnimatedFrameCount = 120;

    /**
     * GIF/APNG 头像解码后的最大边长，默认限制为 60 像素。
     *
     * 该配置只影响 AvatarImage 创建的动图播放器，不影响 JPG/PNG 静态头像，也不影响其他业务
     * 直接使用 AnimatedImagePlayer 时的默认行为。宽高会使用同一个缩放比例，因此非正方形头像
     * 只会等比缩小，不会被拉伸或裁切；按当前 60 配置，256 * 256 会缩为 60 * 60，
     * 200 * 100 会缩为 60 * 30。原图最长边不超过该值时不会放大，设置为 0 表示关闭头像动图缩放。
     *
     * 同一游戏运行期间应保持该值不变，因为同 URL 动图会共享已解码播放器。若运行时修改该值，
     * 必须先让头像节点 clear()，再调用 AvatarImage.clearCache() 并重新加载，才能全部切换到新尺寸。
     *
     * 回退本次优化时：
     * 1. 删除本配置；
     * 2. 将 _createAnimatedResource() 中 AnimatedImagePlayer.create() 的第三个参数删除；
     * 3. 按 AnimatedImagePlayer.ts 文件头注释恢复播放器原始实现。
     */
    public static animatedDecodeMaxSize = 60;

    /**
     * GIF/APNG 头像的抽帧步长，默认每 2 帧保留 1 帧。
     *
     * 1 或小于 1 表示关闭抽帧；2 表示保留第 0、2、4... 帧，并始终保留首帧和末帧。
     * 被抽掉帧仍会在第一次播放时按顺序解码一次，以保证 GIF/APNG 差异帧的合成结果正确，
     * 但其 RGBA 数据不会进入长期缓存。被抽掉帧的显示时长会合并到前一个保留帧，因此总时长
     * 和整体播放速度不变，只会降低动作流畅度。
     *
     * 该配置与 animatedDecodeMaxSize 一样，应在同一游戏运行期间保持不变。同 URL 动图会共享
     * 已解码播放器，若运行时修改本值，必须先让相关头像 clear()，再调用 AvatarImage.clearCache()
     * 并重新加载，才能让已有资源应用新步长。共享缓存 key 不包含步长，是因为头像业务统一使用
     * 此全局配置，避免为同一 URL 建立多套播放器。
     *
     * step=2 时，长期帧 RGBA 内存通常约再减少一半；实际总内存还包含动图源文件、解码器工作
     * 画布、帧描述对象和 GPU 纹理，因此不会严格等于一半。首轮仍需解码全部帧，抽帧主要减少
     * 常驻内存和后续循环调度，不会按相同比例降低首次解码耗时。
     *
     * 回退本次抽帧优化时：
     * 1. 删除本配置和下方的 animatedFrameSampleMinFrameCount；
     * 2. 删除 _createAnimatedResource() 中 frameSampleStep、frameSampleMinFrameCount 传参；
     * 3. 按 AnimatedImagePlayer.ts 文件头的抽帧回退说明恢复播放器。
     */
    public static animatedFrameSampleStep = 2;

    /**
     * GIF/APNG 头像启用抽帧所需超过的原始帧数，当前设置为 18。
     *
     * 判断使用严格大于：
     * 1. 原始帧数为 1～18 时完整保留全部帧，不降低短动图的流畅度；
     * 2. 原始帧数从 19 开始，才按 animatedFrameSampleStep=2 保留第 0、2、4... 帧；
     * 3. 无论是否达到阈值，首帧和末帧都按播放器规则保留。
     *
     * 该阈值只影响长期保留的 RGBA 帧和后续循环调度。GIF/APNG 差异帧在第一次播放时仍必须
     * 按顺序完成解码，不能直接跳过，否则后续画面可能合成错误。
     *
     * 与尺寸、步长配置相同，同一游戏运行期间不要动态修改本值。若确需修改，必须先让相关头像
     * clear()，再调用 AvatarImage.clearCache() 并重新加载，避免旧共享播放器继续使用原配置。
     */
    public static animatedFrameSampleMinFrameCount = 18;

    /**
     * 游戏进场时动图解码的展示节奏。
     *
     * 该配置不限制头像能否显示，其目标是先让游戏界面以默认头像完成首帧渲染，再逐个开始
     * GIF/APNG 的完整解码，避免四个头像在同一帧叠加阻塞主线程。
     *
     * initialDelay 用于给首帧 UI 留出显示机会；interval 是相邻动图解码任务之间的最小等待时间。
     * 单张动图的实际解码耗时仍取决于图片尺寸与帧数，interval 只负责避免连续任务紧贴执行。
     */
    public static deferredAnimatedDecodeInitialDelayMs = 120;
    public static deferredAnimatedDecodeIntervalMs = 80;

    // 串行 Promise 链确保同一时刻最多只有一个 deferAnimatedDecode 动图进入完整解码阶段。
    private static _deferredAnimatedDecodeTail: Promise<void> = Promise.resolve();
    private static _deferredAnimatedDecodeQueueDepth = 0;

    /**
     * 同 URL 的下载请求合并表。
     *
     * 多个头像在同一时刻请求相同 URL 时共享同一个 Promise，只发送一次 XHR；
     * Promise 结束后立即移除。GIF/APNG 下载成功后会转入下方的动图原始字节缓存，
     * 供后续顺序加载同一 URL 的头像直接复用。
     */
    private static readonly _pendingPayloads = new Map<string, Promise<AvatarPayload | null>>();

    /**
     * GIF/APNG 的原始下载字节缓存。
     *
     * 此表的 key 是完整 URL，value 是已经通过文件签名校验的 Uint8Array 与 MIME 类型。
     * 缓存的是压缩后的源文件字节，不是 AnimatedImagePlayer、SpriteFrame、Texture2D，
     * 本身不负责播放状态；已解码播放器、动态纹理与同步播放关系由下方
     * _animatedResources 统一管理。
     *
     * 当前阶段按需求不设置数量或内存上限，也不执行自动淘汰：同一个动图 URL 只要在当前
     * JavaScript 运行时下载成功一次，后续大厅、游戏、结算加载都会直接使用这里的 bytes。
     * 该缓存会在 AvatarImage.clearCache() 被调用时清空；清空 Map 不会影响已经创建并播放中的
     * 动图播放器，因为播放器已经持有自身解码所需的数据与帧资源。
     */
    private static readonly _animatedPayloadResources = new Map<string, AvatarPayload>();

    /**
     * GIF/APNG 的已解码共享资源缓存。
     *
     * key 由完整 URL、loop、playbackRate 组成。播放配置也属于播放器状态的一部分：
     * 相同 URL 但一个要求循环、另一个要求播一次时，不能错误地共用同一个 player。
     *
     * 与 _animatedPayloadResources 相比，此表保存的是完整 AnimatedImagePlayer，包含已解码帧、
     * Texture2D 和 SpriteFrame，内存成本更高，但能避免页面切换或多处显示时的重复解码。
     * 当前不做按数量或内存上限的自动淘汰。AvatarImage.clearCache() 可以清理全部空闲资源，
     * pruneAnimatedResources() 则只清理已经不属于当前玩家的资源；两者都不会销毁正在使用的 player。
     */
    private static readonly _animatedResources = new Map<string, SharedAnimatedAvatarResource>();

    /**
     * 同 URL 动图“解码创建阶段”的合并表。
     *
     * _pendingPayloads 只能合并网络下载；下载结束后，多个节点仍可能同时执行
     * AnimatedImagePlayer.create()。本表继续合并这一步，确保同一 GIF/APNG 在同一时刻只完整
     * 解码一次，其他头像等待同一个共享资源即可。
     */
    private static readonly _pendingAnimatedResources =
        new Map<string, Promise<SharedAnimatedAvatarResource | null>>();

    /**
     * 静态图共享资源缓存。
     *
     * 当前不设置数量或内存上限，也不自动淘汰。相同 URL 始终复用同一套
     * player/Texture2D/SpriteFrame，空闲资源只会在调用 clearCache() 时销毁。
     * 动图不写入此表，而是使用上方的 _animatedResources；两类资源的引用与销毁规则不同。
     */
    private static readonly _staticResources = new Map<string, StaticAvatarResource>();

    /**
     * 同 URL 静态纹理解码的合并表。
     *
     * 网络请求合并只覆盖下载阶段；下载完成后，多个节点仍可能同时开始创建静态纹理。
     * 此表保证相同 URL 在该阶段也只创建一套 player/Texture2D/SpriteFrame。
     */
    private static readonly _pendingStaticResources = new Map<string, Promise<StaticAvatarResource | null>>();

    // 节点上的 Sprite 缓存。requireComponent(Sprite) 保证正常情况下必然存在。
    private _sprite: Sprite | null = null;

    /**
     * AvatarImage 第一次挂到节点时 Sprite 原有的默认图。
     *
     * 游戏头像节点通常在预制体中已配置默认头像。延后动图解码期间显示此帧，而不是清空为透明，
     * 让游戏主界面可以先完成首帧渲染；真正头像准备完成后会由 _applyFrame() 覆盖。
     */
    private _placeholderFrame: SpriteFrame | null = null;

    // 当前节点绑定的 GIF/APNG 共享资源。节点只持有使用权，不能直接 destroy player。
    private _animatedResource: SharedAnimatedAvatarResource | null = null;

    // 当前节点借用的静态共享资源。切图或销毁时必须归还一次引用计数。
    private _staticResource: StaticAvatarResource | null = null;

    /**
     * 递增式请求版本号。
     *
     * load()、clear()、onDestroy() 都会使旧请求失效。异步下载、解码完成后会比较该值，
     * 只有最新请求可以更新 Sprite，避免“旧头像后返回并覆盖新头像”的串图问题。
     */
    private _requestId = 0;

    // 节点重新启用时是否应重新加入共享动图播放驱动。
    private _resumeOnEnable = false;

    /**
     * 获取节点已有的 AvatarImage；没有时动态添加。
     *
     * 调用方不需要手动保证组件存在，但节点必须已挂载 Sprite，
     * 否则 @requireComponent 会在添加组件时自动补齐。
     */
    public static getOrAdd(node: Node): AvatarImage {
        let avatarImage = node.getComponent(AvatarImage);
        if (!avatarImage) {
            avatarImage = node.addComponent(AvatarImage);
        }
        avatarImage._rememberPlaceholderFrame();
        return avatarImage;
    }

    public static clearCache(): void {
        /**
         * 主动清理头像缓存。
         *
         * 只销毁 referenceCount 为 0 的空闲资源；正在被 Sprite 显示的共享纹理不会强制销毁，
         * 因此调用 clearCache() 不会让界面中的头像黑图。仍在使用的静态资源不会被标记为待销毁，
         * 最后一个节点归还引用后仍会留在缓存中，需要后续再次调用 clearCache() 才会释放。
         *
         * GIF/APNG 有两层缓存：
         * 1. 原始 bytes 缓存：清空后后续首次使用需要重新下载；
         * 2. 已解码共享资源缓存：只销毁 users 为空的 player，正在被任意 Sprite 使用的动图不会
         *    被强制销毁，因此不会让界面头像黑图。
         *
         * 正在显示的动图资源会在后续所有使用者切图、clear() 或 onDestroy() 后变为空闲；本次
         * clearCache() 不会追踪或强制销毁这些仍被使用的资源，调用方应在离开房间后再次调用，
         * 或等待下一次主动清理，以释放其完整解码帧和动态纹理。
         */
        this._clearUnusedStaticResources();
        this._clearUnusedAnimatedResources();
        this._animatedPayloadResources.clear();
    }

    /**
     * 按当前仍可能使用的头像 URL，整理 GIF/APNG 缓存。
     *
     * 该方法只处理动图，不影响 JPG/PNG 静态纹理缓存。调用方应把当前玩家的普通 avatar URL
     * 和 NFT RichMediaUrl 都放入 validUrls，避免把当前对局稍后还要显示的头像当成过期资源。
     *
     * 处理规则：
     * 1. URL 仍在 validUrls 中：保留已解码 player、全部帧和原始下载 bytes；如果它之前曾被标记
     *    为待销毁，则取消标记，保证当前玩家可继续跨节点、跨页面复用。
     * 2. URL 不在 validUrls 且 users.size === 0：当前没有任何 AvatarImage 正在显示它，可以立即
     *    destroy player，释放解码帧、SpriteFrame 和动态纹理。
     * 3. URL 不在 validUrls 但 users.size > 0：说明旧页面或过渡节点暂时还在显示它。此时只设置
     *    disposeWhenUnused，最后一个节点 clear()/切图/onDestroy() 后再自动销毁，避免黑图。
     * 4. 不属于当前玩家的压缩源文件 bytes 会直接移除。已经创建好的 player 持有播放所需数据，
     *    删除 bytes 不会影响正在显示的动画；以后若该 URL 再次出现，则需要重新下载。
     *
     * 这里不清理当前仍在进行的网络请求。即使旧请求稍后完成，绑定到节点的资源仍遵守引用保护；
     * 下一次进入 GameView 时会再次按届时的玩家列表整理。
     */
    public static pruneAnimatedResources(validUrls: Set<string>): void {
        const retainedUrls = validUrls || new Set<string>();

        for (const [key, resource] of this._animatedResources) {
            if (retainedUrls.has(resource.url)) {
                // 玩家重新进入或同一 URL 再次成为有效头像时，取消此前留下的延迟销毁标记。
                resource.disposeWhenUnused = false;
                continue;
            }

            if (resource.users.size > 0) {
                // 仍有旧页面节点引用共享帧，只登记延迟销毁，不能在这里强制 destroy。
                resource.disposeWhenUnused = true;
                continue;
            }

            this._destroyAnimatedResource(key, resource);
        }

        for (const url of this._animatedPayloadResources.keys()) {
            if (!retainedUrls.has(url)) {
                this._animatedPayloadResources.delete(url);
            }
        }
    }

    protected onLoad(): void {
        this._sprite = this.getComponent(Sprite);
        this._rememberPlaceholderFrame();
    }

    protected onEnable(): void {
        // 节点重新显示时，仅在此前确实处于播放状态的情况下重新加入共享动图驱动。
        const resource = this._animatedResource;
        if (!resource || !this._resumeOnEnable) {
            return;
        }

        AvatarImage._resumeAnimatedResource(resource);
    }

    protected onDisable(): void {
        const resource = this._animatedResource;
        if (!resource) {
            return;
        }

        // 记录暂停前是否正在播放，避免“本来就是 stop/pause 状态”的动图被错误自动播放。
        this._resumeOnEnable = resource.player.state === AnimatedImagePlayerState.PLAYING;
        AvatarImage._deactivateAnimatedResource(resource, this);
    }

    protected onDestroy(): void {
        // 使所有尚未结束的异步回调失效，再释放当前节点占用的动静态资源。
        this._requestId++;
        this._clearDisplay();
        this._sprite = null;
    }

    public update(dt: number): void {
        /*
         * 同 URL 动图的多个 Sprite 共用一个 AnimatedImagePlayer。只有 tickOwner 可以推进时间，
         * 否则棋盘、头像面板、结算列表同时显示时会在同一帧对同一个 player 调用多次 tick()，
         * 造成动画按节点数量倍速播放。
         */
        const resource = this._animatedResource;
        if (resource && resource.tickOwner === this) {
            resource.player.tick(dt * resource.playbackRate);
        }
    }

    /**
     * 加载远程头像。
     *
     * 每次调用都会先释放当前显示资源，并生成新的 requestId；同一节点短时间连续切换头像时，
     * 最后一次调用拥有最终显示权。主 URL 失败且提供了 fallbackUrl 时，会自动尝试备用头像。
     */
    public async load(options: AvatarImageOptions): Promise<AvatarImageLoadResult> {
        const requestId = ++this._requestId;

        // 先解除旧资源，再加载新头像；requestId 用于忽略旧请求的异步回调。
        this._clearDisplay();
        if (options.deferAnimatedDecode) {
            this._showPlaceholderFrame();
        }
        this._setNftVisible(options.nftNode, false);

        if (!options.url) {
            console.warn('AvatarImage URL is empty');
            return this._result(false, false, false, options.url);
        }

        const primaryResult = await this._loadUrl(options.url, options, requestId, false);
        if (primaryResult.success || primaryResult.canceled || !options.fallbackUrl || options.fallbackUrl === options.url) {
            return primaryResult;
        }

        return this._loadUrl(options.fallbackUrl, options, requestId, true);
    }

    public clear(): void {
        // clear() 与 load() 一样会废弃正在进行的请求，避免清空后旧请求又回写头像。
        this._requestId++;
        this._clearDisplay();
    }

    private async _loadUrl(
        url: string,
        options: AvatarImageOptions,
        requestId: number,
        usedFallback: boolean,
    ): Promise<AvatarImageLoadResult> {
        /**
         * 静态图命中共享纹理缓存时，无需再次下载、解码或创建 Texture2D。
         *
         * _retainCachedStaticResource() 会先增加 referenceCount；若当前请求随后发现已经过期，
         * 必须立刻调用 _releaseStaticResource() 归还这次引用，避免显式清理时误判资源仍在使用。
         */
        const cachedStatic = AvatarImage._retainCachedStaticResource(url);
        if (cachedStatic) {
            if (!this._isCurrent(requestId)) {
                AvatarImage._releaseStaticResource(cachedStatic);
                return this._result(false, true, usedFallback, url);
            }

            this._staticResource = cachedStatic;
            this._applyFrame(cachedStatic.frame, options.limitSize);
            this._setNftVisible(options.nftNode, !!options.showNftFrame && !usedFallback);
            return this._result(true, false, usedFallback, url, false);
        }

        /*
         * GIF/APNG 已解码共享资源命中时，连原始 bytes 缓存和网络下载都无需访问。
         * 此检查必须在 _loadPayload() 之前：否则大厅、棋盘、结算同时请求同一已解码动图时，
         * 仍会无意义地走一次下载/文件头识别流程。
         */
        const cachedAnimated = AvatarImage._getCachedAnimatedResource(url, options);
        if (cachedAnimated) {
            if (!this._isCurrent(requestId)) {
                return this._result(false, true, usedFallback, url);
            }
            return this._bindAnimatedResource(cachedAnimated, options, requestId, usedFallback);
        }

        /*
         * 相同动图可能正由另一个头像节点进行完整解码。直接等待该共享 Promise，避免本节点先走
         * _loadPayload()、随后又排入一条重复的解码任务。pending 的存在已经证明该 URL 是动图。
         */
        const pendingAnimated = AvatarImage._getPendingAnimatedResource(url, options);
        if (pendingAnimated) {
            const resource = await pendingAnimated;
            if (!this._isCurrent(requestId)) {
                return this._result(false, true, usedFallback, url);
            }
            if (!resource) {
                return this._result(false, false, usedFallback, url);
            }
            return this._bindAnimatedResource(resource, options, requestId, usedFallback);
        }

        const payload = await AvatarImage._loadPayload(url);
        if (!this._isCurrent(requestId)) {
            return this._result(false, true, usedFallback, url);
        }
        if (!payload) {
            return this._result(false, false, usedFallback, url);
        }

        if (AvatarImage._isAnimated(payload.mime)) {
            return this._loadAnimatedPayload(payload, url, options, requestId, usedFallback);
        }

        /**
         * JPG/PNG 创建一次共享纹理，多个头像节点复用同一 SpriteFrame。
         *
         * 例如大厅、对局头像、结算页同时显示相同 URL 时，不会为每个节点重复创建
         * Texture2D；各节点只把 Sprite.spriteFrame 指向同一对象，并通过 referenceCount
         * 表示谁仍在使用它。动图使用另一套共享资源缓存，因为它还需要统一维护播放状态与 tickOwner。
         */
        const resource = await AvatarImage._retainStaticResource(url, payload);
        if (!this._isCurrent(requestId)) {
            if (resource) {
                // 创建/获取资源期间请求可能已过期；归还引用但保留缓存，供后续相同 URL 复用。
                AvatarImage._releaseStaticResource(resource);
            }
            return this._result(false, true, usedFallback, url);
        }
        if (!resource) {
            return this._result(false, false, usedFallback, url);
        }

        this._staticResource = resource;
        this._applyFrame(resource.frame, options.limitSize);
        this._setNftVisible(options.nftNode, !!options.showNftFrame && !usedFallback);
        return this._result(true, false, usedFallback, url, false);
    }

    private async _loadAnimatedPayload(
        payload: AvatarPayload,
        url: string,
        options: AvatarImageOptions,
        requestId: number,
        usedFallback: boolean,
    ): Promise<AvatarImageLoadResult> {
        /*
         * _getOrCreateAnimatedResource() 同时负责：
         * 1. 二次检查已存在资源，处理下载结束与解码开始之间的竞争；
         * 2. 合并同 URL 的创建 Promise，确保完整 GIF/APNG 只解码一次；
         * 3. 在 deferAnimatedDecode 开启时，将真正的 create() 放入全局串行队列。
         */
        const resource = await AvatarImage._getOrCreateAnimatedResource(payload, url, options);
        if (!this._isCurrent(requestId)) {
            /*
             * 共享资源不属于本节点；即使当前请求已经过期，也不能 destroy。其他等待同 URL 的头像
             * 可能即将绑定它，且资源会作为空闲缓存服务后续大厅、游戏、结算页面。
             */
            return this._result(false, true, usedFallback, url);
        }
        if (!resource) {
            return this._result(false, false, usedFallback, url);
        }

        return this._bindAnimatedResource(resource, options, requestId, usedFallback);
    }

    private _bindAnimatedResource(
        resource: SharedAnimatedAvatarResource,
        options: AvatarImageOptions,
        requestId: number,
        usedFallback: boolean,
    ): AvatarImageLoadResult {
        /*
         * 同一个 SpriteFrame 可以被多个 Sprite 引用。它们各自的 UITransform 和遮罩保持独立，
         * 但底层 Texture2D 会由共享 player 更新，因此所有相同 URL 的头像显示完全同步的动图帧。
         */
        this._animatedResource = resource;
        resource.users.add(this);
        this._resumeOnEnable = true;

        this._applyFrame(resource.player.spriteFrame, options.limitSize);
        this._setNftVisible(options.nftNode, !!options.showNftFrame && !usedFallback);

        if (this.enabledInHierarchy) {
            /*
             * 已在播放或暂停的缓存资源无需再次等待首帧；只有新的或“所有使用者均已释放后被 stop”
             * 的资源才需要等一个调度周期，以确保第 0 帧可先完成纹理上传和渲染。
             */
            if (options.deferAnimatedDecode && resource.player.state === AnimatedImagePlayerState.STOPPED) {
                this._playSharedAfterFirstFrame(resource, requestId);
            } else {
                AvatarImage._resumeAnimatedResource(resource);
            }
        }

        return this._result(true, false, usedFallback, resource.url, true);
    }

    private static _enqueueDeferredAnimatedDecode<T>(task: () => Promise<T>): Promise<T> {
        /*
         * 每个任务都追加到同一条 Promise 链。前一个任务的 create() 完成并且等待 interval 后，
         * 下一个任务才会开始，避免多个 GIF/APNG 在同一个 JavaScript 时间片内同时进行全帧合成。
         */
        const delayMs = this._deferredAnimatedDecodeQueueDepth === 0
            ? this.deferredAnimatedDecodeInitialDelayMs
            : this.deferredAnimatedDecodeIntervalMs;
        this._deferredAnimatedDecodeQueueDepth++;

        const run = this._deferredAnimatedDecodeTail.then(async () => {
            await this._waitForDeferredAnimatedDecode(delayMs);
            return task();
        });

        // 失败任务不能阻塞后续头像；后续任务会在当前任务成功或失败后继续执行。
        this._deferredAnimatedDecodeTail = run.then(
            () => undefined,
            () => undefined,
        );

        return new Promise<T>((resolve, reject) => {
            run.then(
                (value) => {
                    this._finishDeferredAnimatedDecode();
                    resolve(value);
                },
                (error) => {
                    this._finishDeferredAnimatedDecode();
                    reject(error);
                },
            );
        });
    }

    private static _waitForDeferredAnimatedDecode(delayMs: number): Promise<void> {
        /*
         * 通过定时器让出当前 JavaScript 调用栈，给 Cocos 的更新/绘制循环机会先显示默认头像。
         * 这不改变图片数据或播放逻辑，只改变重型解码任务进入主线程的时机。
         */
        return new Promise((resolve) => {
            setTimeout(resolve, Math.max(0, delayMs));
        });
    }

    private static _finishDeferredAnimatedDecode(): void {
        this._deferredAnimatedDecodeQueueDepth = Math.max(
            0,
            this._deferredAnimatedDecodeQueueDepth - 1,
        );
    }

    private static _getAnimatedResourceKey(url: string, options: AvatarImageOptions): string {
        /*
         * URL 相同不代表播放状态一定可共享。loop 与 playbackRate 会直接改变 player 的行为，
         * 因此将它们纳入 key：默认头像配置相同会共用一套完整解码资源；少见的特殊配置则自动
         * 获得独立资源，避免一个节点修改循环/倍率后影响另一个节点。
         */
        const loop = options.loop !== false;
        const playbackRate = typeof options.playbackRate === 'number' ? options.playbackRate : 1;
        return JSON.stringify([url, loop, playbackRate]);
    }

    private static _getCachedAnimatedResource(
        url: string,
        options: AvatarImageOptions,
    ): SharedAnimatedAvatarResource | null {
        return this._animatedResources.get(this._getAnimatedResourceKey(url, options)) || null;
    }

    private static _getPendingAnimatedResource(
        url: string,
        options: AvatarImageOptions,
    ): Promise<SharedAnimatedAvatarResource | null> | null {
        return this._pendingAnimatedResources.get(this._getAnimatedResourceKey(url, options)) || null;
    }

    private static _getOrCreateAnimatedResource(
        payload: AvatarPayload,
        url: string,
        options: AvatarImageOptions,
    ): Promise<SharedAnimatedAvatarResource | null> {
        const key = this._getAnimatedResourceKey(url, options);
        const cached = this._animatedResources.get(key);
        if (cached) {
            return Promise.resolve(cached);
        }

        const existingPending = this._pendingAnimatedResources.get(key);
        if (existingPending) {
            return existingPending;
        }

        const loop = options.loop !== false;
        const playbackRate = typeof options.playbackRate === 'number' ? options.playbackRate : 1;
        const create = (): Promise<SharedAnimatedAvatarResource | null> => {
            return this._createAnimatedResource(key, payload, url, loop, playbackRate);
        };

        /*
         * deferAnimatedDecode 延后的必须是“创建共享资源”本身。第一个请求登记 pending 后，
         * 后续同 URL 节点会直接等待同一个 Promise，不会再额外进入串行队列或重复调用 create()。
         */
        const pending = options.deferAnimatedDecode
            ? this._enqueueDeferredAnimatedDecode(create)
            : create();
        this._pendingAnimatedResources.set(key, pending);

        pending.then(
            () => {
                if (this._pendingAnimatedResources.get(key) === pending) {
                    this._pendingAnimatedResources.delete(key);
                }
            },
            () => {
                if (this._pendingAnimatedResources.get(key) === pending) {
                    this._pendingAnimatedResources.delete(key);
                }
            },
        );
        return pending;
    }

    private static async _createAnimatedResource(
        key: string,
        payload: AvatarPayload,
        url: string,
        loop: boolean,
        playbackRate: number,
    ): Promise<SharedAnimatedAvatarResource | null> {
        /*
         * 即使进入了串行队列，也可能在等待期间已有非延后请求完成创建。再次检查可防止队列中
         * 的旧任务对同 URL 进行第二次完整解码。
         */
        const cached = this._animatedResources.get(key);
        if (cached) {
            return cached;
        }

        let player: AnimatedImagePlayer;
        try {
            /*
             * 头像动图统一使用固定最大边长、抽帧步长和抽帧帧数阈值。同一 URL 在大厅、游戏、
             * 结算以及多个同屏节点之间仍共享同一个播放器，因此缓存 key 无需增加这些全局配置字段。
             */
            player = await AnimatedImagePlayer.create(payload.bytes, payload.mime, {
                maxSize: this.animatedDecodeMaxSize,
                frameSampleStep: this.animatedFrameSampleStep,
                frameSampleMinFrameCount: this.animatedFrameSampleMinFrameCount,
            });
        } catch (error) {
            console.warn(`AvatarImage failed to decode ${url}: ${String(error)}`);
            return null;
        }

        this._warnAnimatedFrameCount(player, url);

        player.loop = loop;
        const resource: SharedAnimatedAvatarResource = {
            cacheKey: key,
            url,
            player,
            loop,
            playbackRate,
            users: new Set<AvatarImage>(),
            tickOwner: null,
            disposeWhenUnused: false,
        };
        this._animatedResources.set(key, resource);
        return resource;
    }

    private static _releaseAnimatedResource(
        resource: SharedAnimatedAvatarResource,
        user: AvatarImage,
    ): void {
        resource.users.delete(user);
        if (resource.tickOwner === user) {
            resource.tickOwner = null;
        }

        if (resource.users.size === 0) {
            if (resource.disposeWhenUnused) {
                /*
                 * 该 URL 已在 GameView 的当前玩家列表之外。之前因为仍有页面节点使用而没有销毁，
                 * 现在最后一个引用已经归还，可以安全释放完整解码帧和动态纹理。
                 */
                this._destroyAnimatedResource(resource.cacheKey, resource);
                return;
            }

            /*
             * 没有节点继续引用时，将播放器复位到第 0 帧并保留在缓存中。下一次大厅、游戏或结算
             * 再次使用相同 URL 时可立即显示首帧并播放，不会重新下载、解码或创建纹理。
             */
            resource.player.stop();
            resource.tickOwner = null;
            return;
        }

        this._ensureAnimatedTickOwner(resource);
        if (!resource.tickOwner) {
            // 剩余引用可能都处于 disabled 状态；保留资源和帧数据，但不继续消耗播放更新。
            resource.player.pause();
        }
    }

    private static _clearUnusedAnimatedResources(): void {
        /*
         * clearCache() 只能销毁没有任何 Sprite 使用者的共享动图资源。仍被 users 引用的资源可能
         * 同时显示在多个页面或节点，强制 destroy 会使所有引用同一 SpriteFrame 的头像黑图。
         */
        for (const [key, resource] of this._animatedResources) {
            if (resource.users.size > 0) {
                continue;
            }

            this._destroyAnimatedResource(key, resource);
        }
    }

    /**
     * 销毁一项已经无人使用的共享动图资源。
     *
     * Map 身份检查可以防止旧异步流程误删相同 key 下后来创建的新资源；users 检查则是最后一道
     * 引用保护。只有两项都满足时才真正 destroy player，释放解码帧、SpriteFrame 和动态纹理。
     */
    private static _destroyAnimatedResource(
        key: string,
        resource: SharedAnimatedAvatarResource,
    ): void {
        if (resource.users.size > 0 || this._animatedResources.get(key) !== resource) {
            return;
        }

        this._animatedResources.delete(key);
        resource.tickOwner = null;
        resource.disposeWhenUnused = false;
        resource.player.destroy();
    }

    private static _isAnimatedResourceUserActive(
        resource: SharedAnimatedAvatarResource,
        user: AvatarImage,
    ): boolean {
        return user._animatedResource === resource
            && isValid(user.node)
            && user.enabledInHierarchy;
    }

    private static _ensureAnimatedTickOwner(resource: SharedAnimatedAvatarResource): void {
        const currentOwner = resource.tickOwner;
        if (currentOwner && this._isAnimatedResourceUserActive(resource, currentOwner)) {
            return;
        }

        resource.tickOwner = null;
        for (const user of resource.users) {
            if (this._isAnimatedResourceUserActive(resource, user)) {
                resource.tickOwner = user;
                return;
            }
        }
    }

    private static _resumeAnimatedResource(resource: SharedAnimatedAvatarResource): void {
        this._ensureAnimatedTickOwner(resource);
        if (!resource.tickOwner) {
            return;
        }

        if (resource.player.state === AnimatedImagePlayerState.PAUSED) {
            resource.player.resume();
        } else if (resource.player.state !== AnimatedImagePlayerState.PLAYING) {
            resource.player.play();
        }
    }

    private static _deactivateAnimatedResource(
        resource: SharedAnimatedAvatarResource,
        user: AvatarImage,
    ): void {
        if (resource.tickOwner === user) {
            resource.tickOwner = null;
        }

        this._ensureAnimatedTickOwner(resource);
        if (!resource.tickOwner) {
            // users 仍保留 disabled 节点；全部不可见时只暂停，不释放已解码资源。
            resource.player.pause();
        }
    }

    private _clearDisplay(): void {
        /**
         * 统一清理当前节点显示资源。
         *
         * 节点同一时刻只可能绑定静态共享资源或共享动图资源之一。先归还资源使用权，再清空
         * Sprite.spriteFrame，保证静态图引用计数和动图使用者集合都能准确维护。
         */
        this._releaseBoundAnimatedResource();
        this._releaseBoundStaticResource();

        const sprite = this._getSprite();
        if (sprite) {
            sprite.spriteFrame = null;
        }
    }

    private _releaseBoundAnimatedResource(): void {
        const resource = this._animatedResource;
        if (!resource) {
            return;
        }

        // 仅在 Sprite 仍指向该动图帧时清空，避免意外清掉后来绑定的新头像。
        const sprite = this._getSprite();
        if (sprite && sprite.spriteFrame === resource.player.spriteFrame) {
            sprite.spriteFrame = null;
        }

        /*
         * 当前节点只归还共享资源的使用权，绝不能在此 destroy player：
         * 1. 同 URL 的其他头像节点可能仍在显示相同 SpriteFrame；
         * 2. 即使没有其他节点，资源也要保留到大厅、游戏、结算、回大厅等后续页面复用，
         *    从而避免再次完整解码 GIF/APNG。
         */
        this._animatedResource = null;
        this._resumeOnEnable = false;
        AvatarImage._releaseAnimatedResource(resource, this);
    }

    private _releaseBoundStaticResource(): void {
        const resource = this._staticResource;
        if (!resource) {
            return;
        }

        // 静态图资源由全局缓存持有，当前节点只能归还引用，不能在此处 destroy player。
        const sprite = this._getSprite();
        if (sprite && sprite.spriteFrame === resource.frame) {
            sprite.spriteFrame = null;
        }

        this._staticResource = null;
        AvatarImage._releaseStaticResource(resource);
    }

    private _applyFrame(frame: SpriteFrame, limitSize?: number): void {
        const sprite = this._getSprite();
        if (!sprite || !isValid(sprite) || !isValid(this.node)) {
            return;
        }

        const transform = this.getComponent(UITransform);
        if (!transform) {
            return;
        }

        /*
         * 尺寸适配规则：
         *
         * 1. Sprite.SizeMode.RAW 会把 UITransform 改为远程图片的原始像素宽高；
         * 2. 因此必须先记录目标边长。未传 limitSize 时，目标是头像预制体原有的槽位宽度，
         *    而不是设置 RAW 后的图片原始宽度；
         * 3. RAW 后取图片宽高中的较短边，缩放到 targetSize，长边按相同比例扩大。
         *
         * 这样无论头像源文件是正方形、横图还是竖图，都会保证短边填满头像目标尺寸；
         * 同时避免不同分辨率的 JPG/PNG 因原图像素大小不同而显示得忽大忽小。
         */
        const targetSize = limitSize || transform.contentSize.width;

        sprite.spriteFrame = frame;
        sprite.sizeMode = Sprite.SizeMode.RAW;

        const size = transform.contentSize;
        const minSize = Math.min(size.width, size.height);
        if (minSize > 0) {
            const scale = targetSize / minSize;
            transform.setContentSize(size.width * scale, size.height * scale);
        }
    }

    private _rememberPlaceholderFrame(): void {
        /*
         * 只记录第一次看到的 SpriteFrame，后续远程头像、静态缓存或动图帧都不能覆盖它。
         * 这样同一游戏头像节点在再次换人、重新加载或进入下一局时，仍能回到预制体默认图占位。
         */
        if (this._placeholderFrame) {
            return;
        }

        const sprite = this._getSprite();
        if (sprite && sprite.spriteFrame) {
            this._placeholderFrame = sprite.spriteFrame;
        }
    }

    private _showPlaceholderFrame(): void {
        this._rememberPlaceholderFrame();
        const sprite = this._getSprite();
        if (sprite && this._placeholderFrame) {
            /*
             * 不使用 _applyFrame()：默认头像应保留预制体原有的 UITransform 尺寸，不应因远程头像
             * 的 limitSize 规则被重新缩放。
             */
            sprite.spriteFrame = this._placeholderFrame;
        }
    }

    private _playSharedAfterFirstFrame(
        resource: SharedAnimatedAvatarResource,
        requestId: number,
    ): void {
        /*
         * scheduleOnce(..., 0) 会在当前调用栈结束后的下一次组件调度执行。内置 GIF/APNG 解码器
         * 对第 0 帧的 Promise 回调会先运行并上传纹理，因此这一帧可先被 Cocos 渲染，再开始播放。
         */
        this.scheduleOnce(() => {
            if (
                this._animatedResource !== resource
                || !this._isCurrent(requestId)
                || !this.enabledInHierarchy
            ) {
                return;
            }
            AvatarImage._resumeAnimatedResource(resource);
        }, 0);
    }

    private _getSprite(): Sprite | null {
        // 节点或组件可能已被销毁；重新获取可避免使用失效的组件引用。
        if (!this._sprite || !isValid(this._sprite)) {
            this._sprite = this.getComponent(Sprite);
        }
        return this._sprite;
    }

    private _isCurrent(requestId: number): boolean {
        // 节点无效也视为请求过期，异步回调不得再修改已销毁节点。
        return requestId === this._requestId && isValid(this.node);
    }

    private _setNftVisible(node: Node | undefined, visible: boolean): void {
        // NFT 富媒体主图加载失败并使用 fallbackUrl 时，NFT 外框必须同步隐藏。
        if (node && isValid(node)) {
            node.active = visible;
        }
    }

    private _result(
        success: boolean,
        canceled: boolean,
        usedFallback: boolean,
        url: string,
        animated?: boolean,
    ): AvatarImageLoadResult {
        // 统一构造结果对象，调用方可据此区分失败、过期取消和 fallback 成功。
        return { success, canceled, usedFallback, url, animated };
    }

    private static _loadPayload(url: string): Promise<AvatarPayload | null> {
        const cachedAnimated = this._animatedPayloadResources.get(url);
        if (cachedAnimated) {
            /*
             * GIF/APNG 命中的是压缩源文件字节缓存。若已解码共享资源尚不存在，后续会以这些 bytes
             * 创建一次 player；若共享资源已存在，_loadUrl() 会更早命中资源缓存，甚至不会进入此处。
             * 因此此表只负责避免重复下载，不承担播放器、Texture2D 或完整解码帧的缓存职责。
             */
            return Promise.resolve(cachedAnimated);
        }

        const pending = this._pendingPayloads.get(url);
        if (pending) {
            /**
             * 多个头像同时请求同一 URL 时只发起一次网络下载。
             *
             * 这里共享的是“正在进行”的 Promise。请求完成后 Map 会删除该项；
             * 静态图后续优先命中 _staticResources，GIF/APNG 成功后会写入
             * _animatedPayloadResources，供后续顺序加载直接复用原始 bytes。
             */
            return pending;
        }

        // 无论下载成功、失败还是异常，都要删除 pending 记录，避免后续请求永久复用已结束 Promise。
        const request = this._downloadPayload(url).then((payload) => {
            this._pendingPayloads.delete(url);
            if (payload && this._isAnimated(payload.mime)) {
                /*
                 * 只缓存 GIF/APNG：JPG/PNG 已由 _staticResources 缓存最终 GPU 纹理，
                 * 再缓存原始文件字节没有必要。这里不复制 Uint8Array，避免额外分配一份
                 * 相同的压缩文件；动图共享资源首次创建时会使用同一份只读源字节完成解码。
                 */
                this._animatedPayloadResources.set(url, payload);
            }
            return payload;
        }, (error: any) => {
            this._pendingPayloads.delete(url);
            console.warn(`AvatarImage failed to download ${url}: ${String(error)}`);
            return null;
        });

        this._pendingPayloads.set(url, request);
        return request;
    }

    private static _downloadPayload(url: string): Promise<AvatarPayload | null> {
        /*
         * 微信小游戏与 Sud 容器优先使用 wx.downloadFile，而不是 wx.request / XMLHttpRequest：
         *
         * 1. downloadFile 会把 HTTP 响应按原始字节写入临时文件；
         * 2. readFile 从临时文件读取时不会经过 UTF-8 文本解码；
         * 3. JPEG 的 FF D8、PNG 的 89 50、GIF 的 GIF89a 等文件签名可以完整保留，
         *    因此 sniffMime() 能正确识别 JPG、PNG、GIF 和 APNG；
         * 4. XHR 在部分小游戏适配层中可能把二进制错误转换成字符串，若已出现 U+FFFD，
         *    原始字节无法恢复，只能重新通过文件下载方式获取。
         *
         * AvatarImage 仍自己管理请求合并、静态图共享缓存和动图共享资源，不能直接
         * 改用 AnimatedImage 组件；后者不具备头像场景需要的跨节点资源引用与统一 tick 驱动机制。
         */
        const wx = (globalThis as any).wx;
        if (wx && typeof wx.downloadFile === 'function') {
            return this._downloadPayloadByWxDownloadFile(wx, url);
        }

        return this._downloadPayloadByXhr(url);
    }

    /**
     * 微信小游戏的临时文件下载路径。
     *
     * wx.downloadFile 负责保留 HTTP 原始响应，wx.getFileSystemManager().readFile 再读取二进制数据。
     * 这是微信/Sud 容器中 JPG、PNG、GIF、APNG 头像的首选路径。
     */
    private static _downloadPayloadByWxDownloadFile(wx: any, url: string): Promise<AvatarPayload | null> {
        /*
         * 下载完成并不代表已经拿到图片数据：success 回调只提供 tempFilePath。
         * 必须再调用 wx.getFileSystemManager().readFile，才能得到供解码器使用的字节。
         *
         * 临时文件路径仅在当前异步流程中使用，不会写入 AvatarImage 的缓存；静态头像缓存的是
         * 最终创建好的 Texture2D/SpriteFrame，动图则在首次解码后写入按 URL 共享的播放资源。
         */
        return new Promise((resolve) => {
            let finished = false;
            const finish = (payload: AvatarPayload | null): void => {
                if (finished) {
                    return;
                }
                finished = true;
                resolve(payload);
            };

            const options: any = {
                url,
                success: (result: any): void => {
                    const statusCode = result && result.statusCode;
                    if (!((statusCode >= 200 && statusCode < 300) || statusCode === 0)) {
                        console.warn(`AvatarImage wx.downloadFile failed with HTTP ${statusCode}: ${url}`);
                        finish(null);
                        return;
                    }

                    const fs = typeof wx.getFileSystemManager === 'function'
                        ? wx.getFileSystemManager()
                        : null;
                    if (!result || !result.tempFilePath || !fs || typeof fs.readFile !== 'function') {
                        console.warn(
                            `AvatarImage wx temporary-file API is unavailable, falling back to XHR: ${url}`,
                        );
                        this._downloadPayloadByXhr(url).then(finish);
                        return;
                    }

                    try {
                        fs.readFile({
                            filePath: result.tempFilePath,
                            success: (readResult: any): void => {
                                finish(this._createPayloadFromResponse(
                                    readResult && readResult.data,
                                    url,
                                    'wx.downloadFile',
                                ));
                            },
                            fail: (error: unknown): void => {
                                console.warn(
                                    `AvatarImage wx.readFile failed, falling back to XHR: ${url}; ${String(error)}`,
                                );
                                this._downloadPayloadByXhr(url).then(finish);
                            },
                        });
                    } catch (error) {
                        console.warn(
                            `AvatarImage wx.readFile threw an exception, falling back to XHR: ${url}; ${String(error)}`,
                        );
                        this._downloadPayloadByXhr(url).then(finish);
                    }
                },
                fail: (error: unknown): void => {
                    console.warn(
                        `AvatarImage wx.downloadFile failed, falling back to XHR: ${url}; ${String(error)}`,
                    );
                    this._downloadPayloadByXhr(url).then(finish);
                },
            };

            try {
                wx.downloadFile(options);
            } catch (error) {
                console.warn(
                    `AvatarImage wx.downloadFile threw an exception, falling back to XHR: ${url}; ${String(error)}`,
                );
                this._downloadPayloadByXhr(url).then(finish);
            }
        });
    }

    /**
     * 通用 XHR 下载路径。
     *
     * 该路径用于 Web、原生和未提供 wx.downloadFile 的运行环境。部分小游戏适配层可能没有正确
     * 实现 arraybuffer 响应，后续会统一通过 toBytes() 尝试兼容转换；微信小游戏应优先走
     * 临时文件读取路径。
     */
    private static _downloadPayloadByXhr(url: string): Promise<AvatarPayload | null> {
        return new Promise((resolve) => {
            /**
             * 需要以 ArrayBuffer 下载原始字节，原因如下：
             * 1. sniffMime() 需要读取文件签名和 PNG 的 acTL 块，区分静态 PNG 与 APNG；
             * 2. AnimatedImagePlayer.create() 需要原始 GIF/APNG 字节自行解码；
             * 3. 下载完成后不缓存 Uint8Array，避免把压缩源文件长期留在 JS 内存。
             */
            const xhr = new XMLHttpRequest();
            xhr.open('GET', url, true);
            xhr.responseType = 'arraybuffer';

            /*
             * 与 network/Http.ts 的 GET 逻辑保持一致：
             * 只有请求完成（readyState === 4）且 HTTP 状态为 200 时才视为成功。
             *
             * 网络层在失败时可能先触发 readyState 变化，再触发 onerror/ontimeout；
             * finish() 保证 Promise 只结束一次，避免重复处理同一请求。
             */
            let finished = false;
            const finish = (payload: AvatarPayload | null): void => {
                if (finished) {
                    return;
                }
                finished = true;
                resolve(payload);
            };

            xhr.onreadystatechange = (): void => {
                if (xhr.readyState !== 4) {
                    return;
                }

                if (xhr.status !== 200) {
                    console.warn(`AvatarImage request failed with HTTP ${xhr.status}: ${url}`);
                    finish(null);
                    return;
                }

                /*
                 * 部分原生/小游戏适配层即使设置了 arraybuffer，仍可能返回字符串或 TypedArray。
                 * 不在正常路径打印响应详情，由 _createPayloadFromResponse() 统一转换并只在失败时告警。
                 */
                finish(this._createPayloadFromResponse(xhr.response, url, 'xhr'));
            };

            xhr.onerror = (): void => {
                if (finished) {
                    return;
                }
                console.warn(`AvatarImage download failed: ${url}`);
                finish(null);
            };
            xhr.ontimeout = (): void => {
                if (finished) {
                    return;
                }
                console.warn(`AvatarImage download timed out: ${url}`);
                finish(null);
            };
            xhr.send();
        });
    }

    /**
     * 将平台网络层返回的数据校验并转换为头像加载数据。
     *
     * wx.downloadFile 的文件读取结果和 XHR 都调用本方法，确保两条下载路径使用相同的空响应、
     * 文件头和图片格式校验规则。source 仅用于日志定位，不会影响加载行为。
     */
    private static _createPayloadFromResponse(
        response: unknown,
        url: string,
        source: string,
    ): AvatarPayload | null {
        /*
         * 新版 animated-image 的 toBytes() 用于兼容不同网络实现的返回值：
         * ArrayBuffer、TypedArray、Base64 字符串与 Latin-1 二进制字符串都会归一化为 Uint8Array。
         *
         * 这只是 XHR 兜底路径的兼容处理，不能修复已经被 UTF-8 替换字符污染的字符串。
         * 微信环境的正确修复仍是上方 wx.downloadFile + readFile 的临时文件读取路径。
         */
        const bytes = toBytes(response);
        if (!bytes || bytes.byteLength === 0) {
            console.warn(`AvatarImage ${source} response has no usable binary data`, {
                url,
                response: describeResponse(response),
            });
            return null;
        }

        const mime = sniffMime(bytes);
        if (!this._isSupportedMime(mime)) {
            console.warn(`AvatarImage ${source} ${mime}; format is not supported: ${url}`);
            return null;
        }

        return { bytes, mime };
    }

    private static async _retainStaticResource(
        url: string,
        payload: AvatarPayload,
    ): Promise<StaticAvatarResource | null> {
        /**
         * 获取静态共享资源并为当前调用方增加一次引用。
         *
         * 返回非 null 时，调用方必须在不再显示该头像时调用 _releaseStaticResource()；
         * AvatarImage 通过 _releaseBoundStaticResource() 自动完成这一点。该方法有三条路径：
         * 1. 缓存命中：直接增加引用计数；
         * 2. 相同 URL 正在创建纹理：等待同一个 Promise，再增加引用计数；
         * 3. 首次创建：解码、创建 player/Texture2D/SpriteFrame，放入缓存后增加引用计数。
         */
        const cached = this._retainCachedStaticResource(url);
        if (cached) {
            return cached;
        }

        let pending = this._pendingStaticResources.get(url);
        if (!pending) {
            /**
             * 静态 JPG/PNG 虽然只显示一帧，仍使用 AnimatedImagePlayer 创建 Texture2D/SpriteFrame，
             * 以统一图片解码与资源销毁方式。创建成功后只缓存 player.spriteFrame，实际 player
             * 仍保留在 StaticAvatarResource 中，确保显式清理时能够一次释放整套资源。
             */
            pending = AnimatedImagePlayer.create(payload.bytes, payload.mime).then((player) => {
                const resource: StaticAvatarResource = {
                    player,
                    frame: player.spriteFrame,
                    referenceCount: 0,
                };
                this._staticResources.set(url, resource);

                // 纹理创建完成后立即移除 pending；后续请求会从 _staticResources 命中。
                this._pendingStaticResources.delete(url);
                return resource;
            }, (error: any) => {
                this._pendingStaticResources.delete(url);
                console.warn(`AvatarImage failed to decode ${url}: ${String(error)}`);
                return null;
            });
            this._pendingStaticResources.set(url, pending);
        }

        const resource = await pending;
        if (!resource) {
            return null;
        }

        // 当前调用方开始使用该共享资源。每一次 retain 都必须有一次对应的 release。
        resource.referenceCount++;
        return resource;
    }

    private static _retainCachedStaticResource(url: string): StaticAvatarResource | null {
        const cached = this._staticResources.get(url);
        if (!cached) {
            return null;
        }

        // 命中后增加当前头像节点对应的一次使用权。
        cached.referenceCount++;
        return cached;
    }

    private static _releaseStaticResource(resource: StaticAvatarResource): void {
        /**
         * 归还一次静态共享资源引用。
         *
         * Math.max 用于保护异常调用场景，避免引用计数出现负数。引用归零不代表立即销毁：
         * 资源仍会留在缓存中等待复用，只有后续调用 clearCache() 时才会真正释放。
         */
        resource.referenceCount = Math.max(0, resource.referenceCount - 1);
    }

    private static _clearUnusedStaticResources(): void {
        /**
         * 显式清理当前没有头像节点使用的静态共享资源。
         *
         * AvatarImage 不再按缓存数量或预估纹理内存自动淘汰。该方法只由 clearCache() 调用：
         * 1. referenceCount 大于 0 表示仍有 Sprite 正在显示，必须跳过，避免头像黑图；
         * 2. referenceCount 为 0 时，从 Map 删除并 destroy player；
         * 3. player.destroy() 会统一释放该资源持有的 SpriteFrame、Texture2D 和解码器状态。
         */
        for (const [url, resource] of this._staticResources) {
            if (resource.referenceCount > 0) {
                continue;
            }

            this._staticResources.delete(url);
            resource.player.destroy();
        }
    }

    private static _warnAnimatedFrameCount(player: AnimatedImagePlayer, url: string): void {
        const frameCount = player.frameCount;
        if (frameCount > this.maxAnimatedFrameCount) {
            /*
             * 帧数过多会增加解码、播放调度和内存风险，但不应阻断头像展示。
             * 这里只记录原始帧数，播放器仍按尺寸缩放与抽帧配置正常创建并进入共享缓存。
             */
            console.warn(
                `AvatarImage animation frame count exceeds warning threshold `
                + `(${frameCount}/${this.maxAnimatedFrameCount}): ${url}`,
            );
        }
    }

    private static _isSupportedMime(mime: string): mime is AvatarMime {
        // MIME 由文件签名识别，不依赖 URL 后缀；因此后缀为 .png 的 APNG 也能正确进入动图路径。
        return mime === 'image/jpeg'
            || mime === 'image/png'
            || mime === 'image/gif'
            || mime === 'image/apng';
    }

    private static _isAnimated(mime: AvatarMime): boolean {
        // JPG/PNG 仅有一帧；GIF/APNG 则会进入按 URL 共享 player 与动态纹理的动图资源路径。
        return mime === 'image/gif' || mime === 'image/apng';
    }
}
