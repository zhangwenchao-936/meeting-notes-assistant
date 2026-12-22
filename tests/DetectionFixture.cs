using System;
using System.IO;
using System.Media;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;

// Standalone local test client. Only the bundled synthetic audio is played.
class DetectionFixture {
    [STAThread] static void Main(string[] args) {
        var app=new Application();
        var lobby=new Window {Title="会记合成测试大厅",Width=240,Height=115,Content=new Button{Content="加入会议"}};
        Window call=null;
        var player=new SoundPlayer(args[1]);
        player.PlayLooping();
        var timer=new DispatcherTimer {Interval=TimeSpan.FromMilliseconds(200)};
        timer.Tick+=delegate {
            var joined=File.Exists(args[0]);
            if(joined && call==null){
                call=new Window {Title="合成会议测试窗口",Width=240,Height=115,Content=new Button{Content="离开会议"}};
                call.Show();
            }else if(!joined && call!=null){call.Close();call=null;}
        };
        timer.Start();app.Run(lobby);player.Stop();
    }
}
