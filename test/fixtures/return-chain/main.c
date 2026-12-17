typedef struct {
    int cmd_id;
} Command;

typedef struct {
    Command *(*get_table)(void);
} Controller;

static Command *get_table(void)
{
    static Command table[] = {{0}};
    return table;
}

static Controller *get_controller(void)
{
    static Controller controller = {get_table};
    return &controller;
}

int main(void)
{
    int i = 0;
    Command *p = get_controller()->get_table();
    int local = p[i].cmd_id;
    local += get_controller()->get_table()[i].cmd_id;
    return local;
}
