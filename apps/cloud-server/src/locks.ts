/** 按键串行化异步操作的内存互斥锁。 */
export class KeyedAsyncLock {
  private readonly tails = new Map<string, Promise<void>>()

  /** 按先进先出顺序在同一 key 上串行执行 work，互不影响其他 key。 */
  async runExclusive<TValue>(key: string, work: () => Promise<TValue>): Promise<TValue> {
    const previous = this.tails.get(key) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const next = previous.then(
      () => gate,
      () => gate,
    )
    this.tails.set(key, next)
    await previous
    try {
      return await work()
    } finally {
      release()
      if (this.tails.get(key) === next) {
        this.tails.delete(key)
      }
    }
  }
}
