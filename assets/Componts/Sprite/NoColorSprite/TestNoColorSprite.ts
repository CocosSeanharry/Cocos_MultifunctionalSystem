
import { _decorator, Component, director, Director } from 'cc';

const { ccclass, property } = _decorator;

interface TimeSummary {
    stage: string;
    frames: number;
    totalMs: number;
    averageMs: number;
    minMs: number;
    maxMs: number;
}

/**
 * 统计指定帧数内的游戏逻辑和渲染耗时。
 *
 * 游戏逻辑：EVENT_BEFORE_UPDATE -> EVENT_AFTER_UPDATE
 * 渲染阶段：EVENT_AFTER_UPDATE -> EVENT_AFTER_DRAW
 */
@ccclass('TestNoColorSprite')
export class TestNoColorSprite extends Component {
    @property({ min: 1, step: 1, tooltip: '需要统计的完整帧数' })
    public sampleFrames = 200;

    private _frameIndex = 0;
    private _logicStartTime = 0;
    private _renderStartTime = 0;
    private _logicTimerRunning = false;
    private _renderTimerRunning = false;
    private _logicTimes: number[] = [];
    private _renderTimes: number[] = [];

    protected onEnable () {
        this._reset();
        this._addListeners();
        console.log(`[TestNoColorSprite] 开始统计前 ${this.sampleFrames} 个完整帧。`);
    }

    protected onDisable () {
        this._closeRunningTimers();
        this._removeListeners();
    }

    private _addListeners () {
        director.on(Director.EVENT_BEFORE_UPDATE, this._onBeforeUpdate, this);
        director.on(Director.EVENT_AFTER_UPDATE, this._onAfterUpdate, this);
        director.on(Director.EVENT_AFTER_DRAW, this._onAfterDraw, this);
    }

    private _removeListeners () {
        director.off(Director.EVENT_BEFORE_UPDATE, this._onBeforeUpdate, this);
        director.off(Director.EVENT_AFTER_UPDATE, this._onAfterUpdate, this);
        director.off(Director.EVENT_AFTER_DRAW, this._onAfterDraw, this);
    }

    private _onBeforeUpdate () {
        if (this._frameIndex >= this.sampleFrames || this._logicTimerRunning) {
            return;
        }

        console.time(this._logicLabel);
        this._logicStartTime = this._now();
        this._logicTimerRunning = true;
    }

    private _onAfterUpdate () {
        // 组件若在本帧 update 中途启用，将收不到 BEFORE_UPDATE；跳过该残缺帧。
        if (!this._logicTimerRunning) {
            return;
        }

        const now = this._now();
        this._logicTimes.push(now - this._logicStartTime);
        console.timeEnd(this._logicLabel);
        this._logicTimerRunning = false;

        console.time(this._renderLabel);
        this._renderStartTime = this._now();
        this._renderTimerRunning = true;
    }

    private _onAfterDraw () {
        if (!this._renderTimerRunning) {
            return;
        }

        const now = this._now();
        this._renderTimes.push(now - this._renderStartTime);
        console.timeEnd(this._renderLabel);
        this._renderTimerRunning = false;

        this._frameIndex++;
        if (this._frameIndex >= this.sampleFrames) {
            this._finish();
        }
    }

    private _finish () {
        this._removeListeners();

        const result: TimeSummary[] = [
            this._summarize('游戏逻辑', this._logicTimes),
            this._summarize('渲染阶段', this._renderTimes),
        ];

        console.log(`[TestNoColorSprite] ${this._frameIndex} 帧统计完成。`);
        console.table(result);
    }

    private _summarize (stage: string, samples: number[]): TimeSummary {
        const total = samples.reduce((sum, value) => sum + value, 0);
        const min = samples.length > 0 ? Math.min(...samples) : 0;
        const max = samples.length > 0 ? Math.max(...samples) : 0;

        return {
            stage,
            frames: samples.length,
            totalMs: this._round(total),
            averageMs: this._round(samples.length > 0 ? total / samples.length : 0),
            minMs: this._round(min),
            maxMs: this._round(max),
        };
    }

    private _closeRunningTimers () {
        if (this._logicTimerRunning) {
            console.timeEnd(this._logicLabel);
            this._logicTimerRunning = false;
        }
        if (this._renderTimerRunning) {
            console.timeEnd(this._renderLabel);
            this._renderTimerRunning = false;
        }
    }

    private _reset () {
        this._frameIndex = 0;
        this._logicStartTime = 0;
        this._renderStartTime = 0;
        this._logicTimerRunning = false;
        this._renderTimerRunning = false;
        this._logicTimes.length = 0;
        this._renderTimes.length = 0;
    }

    private _now () {
        return typeof performance !== 'undefined' ? performance.now() : Date.now();
    }

    private _round (value: number) {
        return Math.round(value * 1000) / 1000;
    }

    private get _logicLabel () {
        return `[TestNoColorSprite][Logic][Frame ${this._frameNumber}]`;
    }

    private get _renderLabel () {
        return `[TestNoColorSprite][Render][Frame ${this._frameNumber}]`;
    }

    private get _frameNumber () {
        return String(this._frameIndex + 1).padStart(3, '0');
    }
}
