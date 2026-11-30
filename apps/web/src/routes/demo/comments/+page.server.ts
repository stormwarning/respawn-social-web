import type { Actions } from './$types'

/**
 * Stand-ins for the log page's comment actions, so Remove, Edit, and Delete on
 * the demo succeed and the page can show what each one leaves behind. Nothing
 * is written.
 */
export const actions: Actions = {
	hideComment: async () => ({}),
	deleteComment: async () => ({}),
	editComment: async () => ({ edited: { updatedAt: new Date().toISOString() } }),
}
