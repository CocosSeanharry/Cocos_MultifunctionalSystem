import { Vec2, Vec3 } from "cc";

export class VecoUtils {

    /**
     * Vec2 → Vec3
     * @param v2 输入的 Vec2
     * @param z  Z 轴（默认 0）
     * @param out 可选的复用 Vec3，避免 GC
     */
    public static v2ToV3(v2: Vec2, z: number = 0, out?: Vec3): Vec3 {
        if (out) {
            out.set(v2.x, v2.y, z);
            return out;
        }
        return new Vec3(v2.x, v2.y, z);
    }

    /**
     * Vec3 → Vec2
     * @param v3 输入的 Vec3
     * @param out 可选的复用 Vec2，避免 GC
     */
    public static v3ToV2(v3: Vec3, out?: Vec2): Vec2 {
        if (out) {
            out.set(v3.x, v3.y);
            return out;
        }
        return new Vec2(v3.x, v3.y);
    }

}


const COORD_BITS = 16;
const COORD_MASK = 0xFFFF;

/** 二维整数坐标与 int32 键之间的转换，X 占高 16 位，Y 占低 16 位。 */
export class CoordUtils {
    /** 两轴均须为 -32768 到 32767 的整数，超出范围会截断。 */
    public static packCoord32(x: number, y: number): number {
        // 保留各自的低 16 位，避免负数 Y 的符号扩展覆盖 X。
        return ((x & COORD_MASK) << COORD_BITS) | (y & COORD_MASK);
    }

    /** 算术右移还原有符号 X 坐标。 */
    public static unpackX32(key: number): number {
        return key >> COORD_BITS;
    }

    /** 将低 16 位移到符号位后再右移，还原有符号 Y 坐标。 */
    public static unpackY32(key: number): number {
        return (key << COORD_BITS) >> COORD_BITS;
    }
}
