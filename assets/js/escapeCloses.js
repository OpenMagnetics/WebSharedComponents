/**
 * Escape closes a menu or a panel: spread into an options component,
 *     mixins: [escapeCloses((vm) => vm.open, (vm) => { vm.open = false; })],
 * An Escape something else already answered (a dialog, a drop-down list: preventDefault) is left alone.
 */
export function escapeCloses(isOpen, close) {
    return {
        mounted() {
            this.closeOnEscape = (event) => {
                if (event.key === 'Escape' && !event.defaultPrevented && isOpen(this)) close(this);
            };
            window.addEventListener('keydown', this.closeOnEscape);
        },
        beforeUnmount() {
            window.removeEventListener('keydown', this.closeOnEscape);
        },
    };
}
