/**
 * Bấm ô Chi phí / Thu hoạch / Doanh thu trên thẻ vụ thì mở trang tương ứng, lọc sẵn đúng vụ đó.
 * Giữ tạm "vừa bấm vụ nào" để trang đích đọc một lần lúc mở.
 */
export type CycleJumpSection = 'expense' | 'harvest' | 'sales';
export interface CycleJump {
  section: CycleJumpSection;
  cycleId: string;
  /** Cơ cấu chi phí của vụ, để trang Chi phí giải thích vì sao tổng trên thẻ khác danh sách */
  cost?: { total: number; material: number | null; labor: number | null; other: number | null };
}

let pending: CycleJump | null = null;

export function setCycleJump(j: CycleJump): void { pending = j; }
/** Đọc mà chưa xóa (React có thể gọi hàm khởi tạo hai lần); trang đích gọi clearCycleJump sau khi đã mở */
export function peekCycleJump(section: CycleJumpSection): CycleJump | null { return pending?.section === section ? pending : null; }
export function clearCycleJump(): void { pending = null; }
