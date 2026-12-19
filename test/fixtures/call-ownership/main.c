struct Ops { int (*fn)(int); };
int target(int n) { return n; }
void report(int n) { (void)n; }
void install(int (*f)(int)) { (void)f; }
int (*cb)(int);
struct Ops global_ops = { .fn = target };

int run(int param)
{
    int unused = 0;
    int local = target(param);
    int val = local;
    struct Ops ops = {
        .fn = target,
    };
    local = target(2);
    report(local);
    cb = &target;
    install(target);
    return val;
}
int main(void) { return run(1); }
