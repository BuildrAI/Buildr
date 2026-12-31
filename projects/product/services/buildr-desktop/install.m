// Runs from the old bundle. Exchange two verified directories on the same volume.
#import <AppKit/AppKit.h>
#include <sys/stat.h>
#include <signal.h>
#include <stdio.h>
#include <unistd.h>

static BOOL matches(NSString *path, NSString *inode) {
    struct stat s;
    return lstat(path.fileSystemRepresentation, &s) == 0 && S_ISDIR(s.st_mode) &&
        s.st_ino == strtoull(inode.UTF8String, NULL, 10);
}
static BOOL live(pid_t pid) { return kill(pid, 0) == 0 || errno != ESRCH; }
static BOOL clearToSwap(NSString *record, NSString *destination) {
    struct stat s;
    if (lstat(record.fileSystemRepresentation, &s) == 0 || errno != ENOENT) return NO;
    for (NSRunningApplication *app in NSWorkspace.sharedWorkspace.runningApplications)
        if ([app.bundleURL.path isEqualToString:destination]) return NO;
    return YES;
}
static void notice(NSString *message, NSString *stage) {
    NSAlert *alert = [NSAlert new];
    alert.messageText = message;
    alert.informativeText = [@"保留的应用位置：" stringByAppendingString:stage];
    [alert runModal];
}
int main(int argc, const char *argv[]) { @autoreleasepool {
    if (argc != 7) return 2;
    NSArray<NSString *> *args = NSProcessInfo.processInfo.arguments;
    pid_t parent = args[1].intValue;
    NSString *dest=args[2], *stage=args[3], *record=args[4];
    NSString *other=[stage stringByAppendingPathComponent:@"Buildr.app"];
    if (parent<2 || ![dest.lastPathComponent isEqual:@"Buildr.app"] ||
        ![stage.lastPathComponent hasPrefix:@".buildr-update-"] ||
        ![stage.stringByDeletingLastPathComponent isEqual:dest.stringByDeletingLastPathComponent]) return 2;
    for(int i=0;i<300 && live(parent);i++) usleep(100000);
    [NSApplication sharedApplication];
    if(live(parent) || !matches(dest,args[5]) || !matches(other,args[6]) || !clearToSwap(record,dest) ||
       renamex_np(dest.fileSystemRepresentation,other.fileSystemRepresentation,RENAME_SWAP)!=0) {
        notice(@"更新未安装，请重新打开原版 Buildr。",stage);return 1;
    }
    NSURL *url=[NSURL fileURLWithPath:dest isDirectory:YES];
    NSWorkspaceOpenConfiguration *config=[NSWorkspaceOpenConfiguration configuration];
    config.environment = @{@"HOME": NSProcessInfo.processInfo.environment[@"HOME"]};
    config.createsNewApplicationInstance=YES;
    [NSWorkspace.sharedWorkspace openApplicationAtURL:url configuration:config
       completionHandler:^(NSRunningApplication *app, NSError *error) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if(app && !error && [app.bundleURL.path isEqual:dest]) exit(0);
            // Only a definite Launch Services refusal permits rollback. Never exchange under a live app.
            if(!app && error && matches(dest,args[6]) && matches(other,args[5]) && clearToSwap(record,dest) &&
               renamex_np(dest.fileSystemRepresentation,other.fileSystemRepresentation,RENAME_SWAP)==0) {
                [NSWorkspace.sharedWorkspace openApplicationAtURL:url configuration:config completionHandler:nil];
                notice(@"新版无法启动，已恢复原版 Buildr。",stage);
            } else notice(@"无法确认新版启动状态，请检查应用。",stage);
            exit(1);
        });
    }];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,120*NSEC_PER_SEC),dispatch_get_main_queue(),^{ exit(2); });
    [NSApp run];
    return 0;
}}
