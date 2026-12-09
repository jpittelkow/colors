package app.colors.tv.ui

import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableIntState
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.focus.FocusRequester

/**
 * A grid page's way back (2026-12-06): the scroll and the focused item are saved while a video or a channel is on top
 * (MainActivity keeps them), and Back focuses that item again, found by its id ([returnIndex]).
 */
class GridReturn internal constructor(
    val grid: LazyGridState,
    private val id: MutableState<Int?>,
    private val index: MutableIntState,
) {
    /** True once the focus has come back; from then on the first item takes the focus, as it always did. */
    var landed by mutableStateOf(false)
        private set
    private var target = -1

    /** Call from the item's onFocus. */
    fun focused(i: Int, itemId: Int) { id.value = itemId; index.intValue = i }

    /** The index that gets the page's focus requester: the item to come back to until the focus is there. */
    fun focusIndex(ids: List<Int>): Int {
        if (landed) return 0
        if (target < 0) target = returnIndex(ids, id.value, index.intValue)
        return target
    }

    /** Bring that item into reach and focus it. */
    suspend fun land(first: FocusRequester) {
        if (!landed && target > 0 && grid.layoutInfo.visibleItemsInfo.none { it.index == target }) grid.scrollToItem(target)
        first.soon()
        landed = true
    }
}

/** `startId`: the item to focus the first time the page shows (the video he came from), if it is on the page. */
@Composable
fun rememberGridReturn(startId: Int? = null): GridReturn {
    val grid = rememberLazyGridState()
    val id = rememberSaveable { mutableStateOf(startId) }
    val index = rememberSaveable { mutableIntStateOf(0) }
    return remember { GridReturn(grid, id, index) }
}
