import { createAnimatedDecoder, isNativeAnimatedSupported } from './image-decoder';
import type { IAnimatedImageDecoder, IDecodedFrame } from './types';
import { Texture2D, SpriteFrame } from 'cc';

/**
 * [AvatarImage 动图解码缩放优化，2026-08-13]
 *
 * 背景：
 * GIF/APNG 解码器输出的是原始尺寸 RGBA 数据，播放器又会在首次播放过程中逐帧缓存。
 * 例如 256 * 256 的一帧约占 256 KB，多头像、多帧累计后会产生较大的常驻内存。
 *
 * 本次改动：
 * 1. create() 增加可选 maxSize，未传或小于等于 0 时完全保持原逻辑；
 * 2. 宽高使用同一个缩放比例，最长边不超过 maxSize，小图不会被放大；
 * 3. Texture2D 使用缩放后的尺寸；
 * 4. 每帧在写入播放器缓存和上传纹理前进行双线性缩放；
 * 5. 直接替换 decoded.data。内置 GIF/APNG 解码器缓存的是同一个帧对象，因此原尺寸帧数组
 *    会失去长期引用并可由 GC 回收，只保留解码器自身用于逐帧合成的一张原尺寸工作画布。
 *
 * 回退方式：
 * 1. 删除 AnimatedImagePlayerOptions、四个尺寸字段、_resizeDecodedFrameInPlace() 和
 *    resizeRgbaBilinear()；
 * 2. 将 create() 恢复为 create(bytes, mime)，构造函数恢复为只接收 decoder；
 * 3. Texture2D.reset() 的 width/height 恢复为 decoder.width/decoder.height；
 * 4. 删除解码回调中的 this._resizeDecodedFrameInPlace(decoded)。
 *
 * [AvatarImage 动图抽帧优化，2026-08-13]
 *
 * 背景：
 * 动图等比缩小只能减少“单帧”内存，若原图帧数很多，全部缓存后仍会占用较多内存。
 * GIF/APNG 的后续帧可能只记录相对上一帧发生变化的区域，因此不能直接跳过中间帧解码，
 * 否则后面的完整画面可能合成错误。
 *
 * 本次改动：
 * 1. create() 增加可选 frameSampleStep 与 frameSampleMinFrameCount；
 *    step 为 1、0、负数或未传时不抽帧；原始帧数未超过阈值时也不抽帧；
 * 2. step=2 时保留第 0、2、4... 帧，并始终额外保留最后一帧；
 * 3. 被抽掉的帧仍按原顺序完成一次解码，保证差异帧合成结果正确，但不会缩放、缓存或上传纹理；
 * 4. 被抽掉帧的 duration 累加到前一个保留帧，使动画总时长和整体播放速度保持不变；
 * 5. 被抽掉帧的 data 原地替换为共享空数组。内置 GIF/APNG 解码器缓存的是同一个帧对象，
 *    因此可以同时释放播放器与解码器对该帧 RGBA 数据的长期引用；
 * 6. 后续循环只遍历保留帧，不会重新解码或调度已经抽掉的帧。
 *
 * 回退抽帧优化时：
 * 1. 删除 AnimatedImagePlayerOptions.frameSampleStep 和 frameSampleMinFrameCount；
 * 2. 删除 _retainedFrameIndices、_retainedPositionByFrame、_sourceFrameDurations、
 *    retainedFrameCount getter 及相关辅助方法；
 * 3. 将 tick()、seekToFrame()、_presentFrame() 恢复为逐个原始帧播放与缓存；
 * 4. 删除 AvatarImage.ts 中 animatedFrameSampleStep、animatedFrameSampleMinFrameCount
 *    配置及 create() 对应传参。
 */
export interface AnimatedImagePlayerOptions {
    /** 解码后纹理的最大边长；0、负数或未传表示保持原始尺寸。 */
    maxSize?: number;
    /**
     * [AvatarImage 动图抽帧优化]
     * 帧采样步长。1、0、负数或未传表示保留全部帧；2 表示保留第 0、2、4... 帧。
     * 无论步长是多少，首帧和末帧都会保留。
     */
    frameSampleStep?: number;
    /**
     * [AvatarImage 动图抽帧优化]
     * 启用抽帧所需超过的原始帧数阈值。例如设置为 18 时，1～18 帧全部保留，
     * 从 19 帧开始才应用 frameSampleStep。
     *
     * 0、负数或未传表示不设置帧数门槛，只要 frameSampleStep 大于 1 就按原规则抽帧，
     * 以保证旧调用方不传该参数时的行为与增加阈值前完全一致。
     */
    frameSampleMinFrameCount?: number;
}

// [AvatarImage 动图抽帧优化] 所有被抽掉帧共用空数组，避免为每一帧额外创建空对象。
const EMPTY_FRAME_DATA = new Uint8Array(0);

export enum AnimatedImagePlayerState {
    INIT,
    PLAYING,
    PAUSED,
    STOPPED,
}

export class AnimatedImagePlayer {
    // [AvatarImage 动图解码缩放优化] options 为可选参数，旧调用不传时行为不变。
    public static create (
        bytes: Uint8Array,
        mime = 'image/apng',
        options?: AnimatedImagePlayerOptions,
    ): Promise<AnimatedImagePlayer> {
        return createAnimatedDecoder(bytes, mime)
            .then((decoder) => new AnimatedImagePlayer(decoder, options));
    }

    public static isNativeSupported (mime = 'image/apng'): boolean {
        return isNativeAnimatedSupported(mime);
    }

    public static get forceBuiltinDecoder (): boolean {
        return (globalThis as { __forceBuiltinDecoder?: boolean }).__forceBuiltinDecoder === true;
    }
    public static set forceBuiltinDecoder (value: boolean) {
        (globalThis as { __forceBuiltinDecoder?: boolean }).__forceBuiltinDecoder = value;
    }

    private _decoder: IAnimatedImageDecoder;
    private _texture: Texture2D;
    private _spriteFrame: SpriteFrame;
    private _state = AnimatedImagePlayerState.STOPPED;
    private _loop = true;
    private _currentFrame = 0;
    private _accumMs = 0;
    private _duration = 0;
    private _frameCache: (IDecodedFrame | undefined)[];
    private _frameDurations: number[];
    // [AvatarImage 动图抽帧优化] 记录每个原始帧的时长，避免异步重复请求时重复累计总时长。
    private _sourceFrameDurations: number[];
    private _pendingDecode = false;
    private _destroyed = false;

    /**
     * [AvatarImage 动图抽帧优化]
     * _retainedFrameIndices 保存实际参与循环播放的原始帧下标；
     * _retainedPositionByFrame 用于 O(1) 查找当前保留帧在播放序列中的位置。
     * frameCount 仍返回原始帧数，确保外部帧数告警和旧接口语义不变。
     */
    private readonly _retainedFrameIndices: number[];
    private readonly _retainedPositionByFrame: number[];

    // [AvatarImage 动图解码缩放优化] 保存原始尺寸与最终纹理尺寸，逐帧缩放时重复使用。
    private readonly _sourceWidth: number;
    private readonly _sourceHeight: number;
    private readonly _outputWidth: number;
    private readonly _outputHeight: number;

    private constructor (decoder: IAnimatedImageDecoder, options?: AnimatedImagePlayerOptions) {
        this._decoder = decoder;
        this._frameCache = new Array<IDecodedFrame | undefined>(decoder.frameCount);
        this._frameDurations = new Array<number>(decoder.frameCount).fill(-1);
        this._sourceFrameDurations = new Array<number>(decoder.frameCount).fill(-1);

        /*
         * [AvatarImage 动图抽帧优化]
         * Math.floor 避免小数配置产生不明确结果。requestedFrameSampleStep 小于等于 1 时不抽帧；
         * 原始帧数必须严格大于 frameSampleMinFrameCount 才启用抽帧，因此阈值为 18 时，
         * 18 帧不会抽，19 帧才开始抽。
         *
         * 阈值未传时按 0 处理，保持此前“只要 step > 1 就抽帧”的默认行为，不影响 Demo 或其他
         * 直接使用 AnimatedImagePlayer.create() 的业务。
         * 最后一帧即使不满足 index % step === 0 也会保留，避免非循环动画丢失最终状态。
         */
        const requestedFrameSampleStep = Math.max(1, Math.floor(options?.frameSampleStep || 1));
        const frameSampleMinFrameCount = Math.max(
            0,
            Math.floor(options?.frameSampleMinFrameCount || 0),
        );
        const frameSampleStep = decoder.frameCount > frameSampleMinFrameCount
            ? requestedFrameSampleStep
            : 1;
        this._retainedFrameIndices = [];
        this._retainedPositionByFrame = new Array<number>(decoder.frameCount).fill(-1);
        for (let index = 0; index < decoder.frameCount; index++) {
            const shouldRetain = frameSampleStep <= 1
                || index === 0
                || index === decoder.frameCount - 1
                || index % frameSampleStep === 0;
            if (shouldRetain) {
                this._retainedPositionByFrame[index] = this._retainedFrameIndices.length;
                this._retainedFrameIndices.push(index);
            }
        }

        /*
         * [AvatarImage 动图解码缩放优化]
         * 只限制最长边，宽高共用同一个 scale，例如 maxSize=160 时 200 * 100 会变成 160 * 80，
         * 不会被强制拉伸为正方形。Math.min(1, ...) 保证原图较小时不会被放大。
         */
        this._sourceWidth = decoder.width;
        this._sourceHeight = decoder.height;
        const maxSize = Math.max(0, options?.maxSize || 0);
        const sourceMaxSize = Math.max(this._sourceWidth, this._sourceHeight);
        const scale = maxSize > 0 && sourceMaxSize > maxSize
            ? maxSize / sourceMaxSize
            : 1;
        this._outputWidth = Math.max(1, Math.round(this._sourceWidth * scale));
        this._outputHeight = Math.max(1, Math.round(this._sourceHeight * scale));

        const texture = new Texture2D();
        texture.reset({
            // [AvatarImage 动图解码缩放优化] GPU 纹理同步使用缩放后的尺寸。
            width: this._outputWidth,
            height: this._outputHeight,
            format: Texture2D.PixelFormat.RGBA8888,
            mipmapLevel: 1,
        });
        this._texture = texture;

        const spriteFrame = new SpriteFrame();
        spriteFrame.texture = texture;
        spriteFrame.packable = false;
        this._spriteFrame = spriteFrame;

        this._requestFrame(0);
    }

    get spriteFrame (): SpriteFrame {
        return this._spriteFrame;
    }

    get texture (): Texture2D {
        return this._texture;
    }

    get frameCount (): number {
        return this._decoder.frameCount;
    }

    /**
     * [AvatarImage 动图抽帧优化]
     * 实际长期保留 RGBA 数据的帧数。frameCount 是源文件原始帧数，本值用于更准确地估算
     * 播放器帧缓存内存；未开启抽帧时两者相等。
     */
    get retainedFrameCount (): number {
        return this._retainedFrameIndices.length;
    }

    get currentFrame (): number {
        return this._currentFrame;
    }

    get state (): AnimatedImagePlayerState {
        return this._state;
    }

    get duration (): number {
        return this._duration;
    }

    get loop (): boolean {
        return this._loop;
    }
    set loop (value: boolean) {
        this._loop = value;
    }

    public play (): void {
        if (this._destroyed) { return; }
        if (this._state === AnimatedImagePlayerState.STOPPED) {
            this._currentFrame = 0;
            this._accumMs = 0;
            this._requestFrame(0);
        }
        this._state = AnimatedImagePlayerState.PLAYING;
    }

    public pause (): void {
        if (this._state === AnimatedImagePlayerState.PLAYING) {
            this._state = AnimatedImagePlayerState.PAUSED;
        }
    }

    public resume (): void {
        if (this._state === AnimatedImagePlayerState.PAUSED) {
            this._state = AnimatedImagePlayerState.PLAYING;
        }
    }

    public stop (): void {
        this._state = AnimatedImagePlayerState.STOPPED;
        this._currentFrame = 0;
        this._accumMs = 0;
        this._requestFrame(0);
    }

    public seekToFrame (index: number): void {
        if (this._destroyed) { return; }
        const clamped = Math.max(0, Math.min(index, this.frameCount - 1));
        /*
         * [AvatarImage 动图抽帧优化]
         * 若目标正好是被抽掉帧，定位到它前面的保留帧。被抽掉帧的显示时长已经合并到该帧，
         * 因此这与顺序播放时屏幕上实际可见的画面一致。
         */
        this._currentFrame = this._getRetainedFrameAtOrBefore(clamped);
        this._accumMs = 0;
        this._requestFrame(this._currentFrame);
    }

    public tick (dt: number): void {
        if (
            this._destroyed
            || this._state !== AnimatedImagePlayerState.PLAYING
            || this.retainedFrameCount <= 1
        ) {
            return;
        }
        this._accumMs += dt * 1000;
        // [AvatarImage 动图抽帧优化] 循环上限使用保留帧数，抽掉帧不会参与后续播放调度。
        let guard = this.retainedFrameCount;
        while (guard-- > 0) {
            const frameDur = this._frameDurations[this._currentFrame];
            if (frameDur < 0) {
                this._requestFrame(this._currentFrame);
                break;
            }
            if (this._accumMs < frameDur) {
                break;
            }
            this._accumMs -= frameDur;
            const currentPosition = this._retainedPositionByFrame[this._currentFrame];
            const nextPosition = currentPosition + 1;
            if (nextPosition >= this.retainedFrameCount) {
                if (this._loop) {
                    this._currentFrame = this._retainedFrameIndices[0];
                } else {
                    this._currentFrame = this._retainedFrameIndices[this.retainedFrameCount - 1];
                    this._state = AnimatedImagePlayerState.STOPPED;
                    break;
                }
            } else {
                this._currentFrame = this._retainedFrameIndices[nextPosition];
            }
            this._requestFrame(this._currentFrame);
        }
    }

    public destroy (): void {
        if (this._destroyed) { return; }
        this._destroyed = true;
        this._state = AnimatedImagePlayerState.STOPPED;
        this._decoder.destroy();
        this._frameCache.length = 0;
        this._spriteFrame.destroy();
        this._texture.destroy();
    }

    private _requestFrame (index: number): void {
        this._presentFrame(index);
    }

    private _presentFrame (index: number): void {
        if (this._destroyed) { return; }
        const frame = this._frameCache[index];
        const durationReady = this._frameDurations[index] >= 0;
        if (frame && durationReady) {
            if (index === this._currentFrame) {
                this._texture.uploadData(frame.data, 0);
            }
            return;
        }
        if (this._pendingDecode) { return; }
        this._pendingDecode = true;

        /*
         * [AvatarImage 动图抽帧优化]
         * 一个“保留帧组”由当前保留帧和它后面连续的被抽掉帧组成。例如 step=2 时，
         * 第 0 组是 [0, 1]，第 2 组是 [2, 3]。组内帧全部顺序解码，但仅缓存并上传组首帧；
         * 组内所有 duration 相加后写到组首帧，使后续循环可以直接从一个保留帧跳到下一个。
         */
        this._decodeRetainedFrameGroup(index).then(() => {
            this._pendingDecode = false;
            /*
             * 解码期间可能发生 seekToFrame()。若当前目标已经变化，主动补一次请求，
             * 避免暂停状态下必须等下一次 tick 才能显示新目标。
             */
            if (!this._destroyed && index !== this._currentFrame) {
                this._requestFrame(this._currentFrame);
            }
        }).catch((e) => {
            this._pendingDecode = false;
            console.warn(`AnimatedImagePlayer failed to decode frame group ${index}: ${String(e)}`);
        });
    }

    /**
     * [AvatarImage 动图抽帧优化]
     *
     * 顺序解码一个保留帧及其后方被抽掉帧。GIF/APNG 内置解码器依赖前一帧合成状态，所以即使
     * 某一帧最终不显示，也必须执行 decodeFrame()。被抽掉帧只读取 duration，随后立刻将 data
     * 替换为空数组；保留帧才执行等比缩放、写入缓存并上传纹理。
     */
    private async _decodeRetainedFrameGroup (retainedIndex: number): Promise<void> {
        const retainedPosition = this._retainedPositionByFrame[retainedIndex];
        if (retainedPosition < 0) {
            return;
        }

        const nextRetainedIndex = retainedPosition + 1 < this.retainedFrameCount
            ? this._retainedFrameIndices[retainedPosition + 1]
            : this.frameCount;
        let groupDuration = 0;

        for (let index = retainedIndex; index < nextRetainedIndex; index++) {
            const decoded = await this._decoder.decodeFrame(index);
            if (this._destroyed) {
                return;
            }

            if (this._sourceFrameDurations[index] < 0) {
                this._sourceFrameDurations[index] = decoded.duration;
                this._duration += decoded.duration;
            }
            groupDuration += this._sourceFrameDurations[index];

            if (index === retainedIndex) {
                // [AvatarImage 动图解码缩放优化] 仅长期保留帧需要在缓存和 uploadData() 前缩放。
                this._resizeDecodedFrameInPlace(decoded);
                this._frameCache[index] = decoded;
                if (index === this._currentFrame) {
                    this._texture.uploadData(decoded.data, 0);
                }
            } else {
                /*
                 * 内置解码器与播放器持有同一个 IDecodedFrame。原地替换 data 后，原始 RGBA 数组
                 * 同时失去两边的长期引用；解码器用于合成后续帧的工作画布是独立数据，不受影响。
                 */
                decoded.data = EMPTY_FRAME_DATA;
            }
        }

        this._frameDurations[retainedIndex] = groupDuration;
    }

    /**
     * [AvatarImage 动图抽帧优化]
     * 将任意原始帧下标映射到不大于它的最近保留帧。数组规模就是源帧数，倒序查找只在主动
     * seekToFrame() 时发生，不进入每帧 update 热路径。
     */
    private _getRetainedFrameAtOrBefore (index: number): number {
        for (let current = index; current >= 0; current--) {
            if (this._retainedPositionByFrame[current] >= 0) {
                return current;
            }
        }
        return this._retainedFrameIndices[0];
    }

    /**
     * [AvatarImage 动图解码缩放优化]
     *
     * 直接替换传入帧对象的 data，而不是创建一个新的 IDecodedFrame：
     * 内置 GIF/APNG 解码器会把该帧对象同时保存在自己的缓存中，原地替换才能让解码器缓存与
     * 播放器缓存共同指向缩小后的数组，避免原尺寸帧仍被解码器长期引用。
     */
    private _resizeDecodedFrameInPlace (frame: IDecodedFrame): void {
        if (
            this._sourceWidth === this._outputWidth
            && this._sourceHeight === this._outputHeight
        ) {
            return;
        }

        const outputByteLength = this._outputWidth * this._outputHeight * 4;
        if (frame.data.byteLength === outputByteLength) {
            // 同一个解码器缓存帧再次返回时可能已经缩放，避免重复处理。
            return;
        }

        const sourceByteLength = this._sourceWidth * this._sourceHeight * 4;
        if (frame.data.byteLength !== sourceByteLength) {
            console.warn(
                `AnimatedImagePlayer cannot resize an unexpected RGBA frame: `
                + `${frame.data.byteLength}/${sourceByteLength}`,
            );
            return;
        }

        frame.data = resizeRgbaBilinear(
            frame.data,
            this._sourceWidth,
            this._sourceHeight,
            this._outputWidth,
            this._outputHeight,
        );
    }
}

/**
 * [AvatarImage 动图解码缩放优化]
 *
 * 对 RGBA8888 数据执行双线性缩放。每个目标像素从源图相邻四个像素插值，清晰度优于最近邻；
 * 该处理只在某一帧首次解码时执行一次，后续播放直接复用缩放后的帧缓存。
 */
function resizeRgbaBilinear (
    source: Uint8Array,
    sourceWidth: number,
    sourceHeight: number,
    outputWidth: number,
    outputHeight: number,
): Uint8Array {
    const output = new Uint8Array(outputWidth * outputHeight * 4);
    const scaleX = sourceWidth / outputWidth;
    const scaleY = sourceHeight / outputHeight;

    for (let outputY = 0; outputY < outputHeight; outputY++) {
        const sourceY = (outputY + 0.5) * scaleY - 0.5;
        const y0 = Math.max(0, Math.floor(sourceY));
        const y1 = Math.min(sourceHeight - 1, y0 + 1);
        const weightY = Math.max(0, Math.min(1, sourceY - y0));

        for (let outputX = 0; outputX < outputWidth; outputX++) {
            const sourceX = (outputX + 0.5) * scaleX - 0.5;
            const x0 = Math.max(0, Math.floor(sourceX));
            const x1 = Math.min(sourceWidth - 1, x0 + 1);
            const weightX = Math.max(0, Math.min(1, sourceX - x0));

            const topLeft = (y0 * sourceWidth + x0) * 4;
            const topRight = (y0 * sourceWidth + x1) * 4;
            const bottomLeft = (y1 * sourceWidth + x0) * 4;
            const bottomRight = (y1 * sourceWidth + x1) * 4;
            const outputOffset = (outputY * outputWidth + outputX) * 4;

            for (let channel = 0; channel < 4; channel++) {
                const top = source[topLeft + channel]
                    + (source[topRight + channel] - source[topLeft + channel]) * weightX;
                const bottom = source[bottomLeft + channel]
                    + (source[bottomRight + channel] - source[bottomLeft + channel]) * weightX;
                output[outputOffset + channel] = Math.round(
                    top + (bottom - top) * weightY,
                );
            }
        }
    }

    return output;
}
