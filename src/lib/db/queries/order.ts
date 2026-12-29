import { orders } from '@/lib/db/schema/orders/tables'
import { runQuery } from '@/lib/db/utils/run-query'
import { db } from '@/lib/drizzle'

export const OrderRepository = {
  async createOrders(args: Array<typeof orders.$inferInsert>) {
    return runQuery(async () => {
      await db.insert(orders).values(args)
      return { data: true, error: null }
    }, 'createOrders')
  },
}
