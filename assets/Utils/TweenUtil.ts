import { Node, Tween } from "cc";

/**Tween 动画工具 */
export class TweenUtil {

    /**
     * 指定一个tween动画，到达raceTime后强制结束
     * @param tween 传入的tween实例
     * @param callback 结束后的回调函数
     * @param raceTime 超时时间 (ms)
     */
    static async RaceTween(tween: Tween<Node>, callback: Function, raceTime: number) {
        let timer: any; // 用于保存定时器ID，方便后续清理

        let timePromise = new Promise((resolve) => {
            timer = setTimeout(resolve, raceTime);
        });

        const tweenPromise = new Promise((resolve) => {
            try {
                tween.call(() => {
                    resolve(null);
                }).start();
            } catch (error) {
                console.error("执行 tween 失败", error)
                resolve(null);
            }
        });

        await Promise.race([tweenPromise, timePromise]);

        clearTimeout(timer);

        tween.stop();

        if (typeof callback === 'function') {
            callback();
        }
    }
}