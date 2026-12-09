package app.colors.tv.ui

/*
 * Back to a list page (2026-12-06): the page is built again and asks the server again, so the rows or the grid may
 * have changed while the video played (the video just watched moves into "Continue watching", or drops out). The
 * focus goes back to the same video if it is still in the same row, otherwise to the same place, as near as there is.
 */

/** The index to focus in a list of video (or channel) ids: `id` if it is still there, else `index`, kept in range. */
fun returnIndex(ids: List<Int>, id: Int?, index: Int): Int {
    if (ids.isEmpty()) return 0
    val found = if (id == null) -1 else ids.indexOf(id)
    return if (found >= 0) found else index.coerceIn(0, ids.lastIndex)
}

/**
 * The row and card to focus on Home: the row with `rowId` (else the row at `row`), and in it the card with `cardId`
 * (else the card at `col`). `rows` are each row's id and its cards' ids.
 */
fun returnSpot(rows: List<Pair<String, List<Int>>>, rowId: String?, cardId: Int?, row: Int, col: Int): Pair<Int, Int> {
    if (rows.isEmpty()) return 0 to 0
    val byId = rows.indexOfFirst { it.first == rowId }
    val ri = if (byId >= 0) byId else row.coerceIn(0, rows.lastIndex)
    if (rows[ri].second.isEmpty()) return 0 to 0
    return ri to returnIndex(rows[ri].second, cardId, col)
}

/**
 * The channel at the end of its Home row (ADR 0047), as an id among the row's video ids, so Back from the channel's
 * page finds it again like any card. Video ids are 1 and up.
 */
const val CHANNEL_CARD = -1

/** A Home row's places, in order: its videos, then its channel if it ends with one. */
fun rowPlaces(cardIds: List<Int>, endsWithChannel: Boolean): List<Int> = if (endsWithChannel) cardIds + CHANNEL_CARD else cardIds

/**
 * Search's results are one grid: the line of channels (when any matched) is item 0, then the videos, three to a
 * line. The item to start the grid at so the place he left shows: the channels' line, or that video's line.
 */
fun searchStart(index: Int, onChannel: Boolean, hasChannels: Boolean): Int =
    if (onChannel || index < 0) 0 else index - index % 3 + (if (hasChannels) 1 else 0)
