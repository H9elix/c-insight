void board_init(void);

#ifdef BOARD_A
void board_init(void) { /* 平台 A */ }
#else
void board_init(void) { /* 平台 B */ }
#endif

int main(void) {
    board_init();
    return 0;
}
