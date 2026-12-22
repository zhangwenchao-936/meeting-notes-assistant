using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

public sealed class RecordingBar : Form {
    readonly ToolTip tips = new ToolTip();
    readonly Label state, clock;
    public readonly Button PauseButton, StopButton, RestoreButton, TrayButton;
    Point dragOffset;
    bool paused;

    public RecordingBar() {
        Text = "会记 · 录音状态";
        TopMost = true;
        ShowInTaskbar = false;
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ClientSize = new Size(316, 52);
        DoubleBuffered = true;
        BackColor = Color.FromArgb(29, 35, 47);
        ForeColor = Color.White;
        Region = Rounded(ClientRectangle, 16);
        var area = Screen.FromPoint(Cursor.Position).WorkingArea;
        Location = new Point(area.Right-Width-20, area.Top+20);
        state = new Label { Bounds=new Rectangle(44, 0, 50, Height), TextAlign=ContentAlignment.MiddleLeft,
            Font=new Font("Microsoft YaHei UI", 13, FontStyle.Regular, GraphicsUnit.Pixel) };
        clock = new Label { Bounds=new Rectangle(94, 0, 66, Height), TextAlign=ContentAlignment.MiddleLeft,
            Font=new Font("Segoe UI", 17, FontStyle.Bold, GraphicsUnit.Pixel) };
        Controls.Add(state); Controls.Add(clock);
        foreach(Control part in new Control[]{this,state,clock}) {
            part.MouseDown += (s,e)=>{if(e.Button==MouseButtons.Left)dragOffset=PointToClient(Cursor.Position);};
            part.MouseMove += (s,e)=>{
                if(e.Button!=MouseButtons.Left)return;
                Point cursor=Cursor.Position;
                Rectangle work=Screen.FromPoint(cursor).WorkingArea;
                Location=new Point(Math.Max(work.Left,Math.Min(work.Right-Width,cursor.X-dragOffset.X)),
                    Math.Max(work.Top,Math.Min(work.Bottom-Height,cursor.Y-dragOffset.Y)));
            };
        }
        PauseButton = ActionButton(155, "\uE769", "暂停", Color.FromArgb(52, 62, 79));
        StopButton = ActionButton(193, "\uE71A", "停止并保存", Color.FromArgb(255, 104, 107));
        StopButton.ForeColor = BackColor;
        RestoreButton = ActionButton(239, "\uE740", "展开会记", BackColor);
        TrayButton = ActionButton(274, "\uE921", "收入托盘", BackColor);
        UpdateStatus(false, 0);
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    static Region Rounded(Rectangle rect, int radius) {
        int d=radius*2;
        using(var path=new GraphicsPath()) {
            path.AddArc(0,0,d,d,180,90);
            path.AddArc(rect.Width-d,0,d,d,270,90);
            path.AddArc(rect.Width-d,rect.Height-d,d,d,0,90);
            path.AddArc(0,rect.Height-d,d,d,90,90);
            path.CloseFigure();
            return new Region(path);
        }
    }
    // Some Windows hosts expose the native caption rather than AccessibleName.
    sealed class IconButton : Button {
        public string Glyph;
        protected override void OnPaint(PaintEventArgs e) {
            var background=ClientRectangle.Contains(PointToClient(Cursor.Position))
                ? ControlPaint.Light(BackColor,0.12f) : BackColor;
            e.Graphics.Clear(background);
            TextRenderer.DrawText(e.Graphics,Glyph,Font,ClientRectangle,ForeColor,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);
            if(Focused && ShowFocusCues)ControlPaint.DrawFocusRectangle(e.Graphics,Rectangle.Inflate(ClientRectangle,-4,-4),ForeColor,background);
        }
    }
    Button ActionButton(int left, string glyph, string name, Color background) {
        var button=new IconButton { Text=name, Glyph=glyph, FlatStyle=FlatStyle.Flat,
            Bounds=new Rectangle(left,10,32,32), BackColor=background, Cursor=Cursors.Hand,
            Font=new Font("Segoe MDL2 Assets",14,FontStyle.Regular,GraphicsUnit.Pixel) };
        button.FlatAppearance.BorderSize=0;
        button.Region=Rounded(button.ClientRectangle,10);
        tips.SetToolTip(button,name);
        Controls.Add(button);
        return button;
    }
    public void UpdateStatus(bool isPaused, int seconds) {
        clock.Text=String.Format("{0:00}:{1:00}",seconds/60,seconds%60);
        if(paused==isPaused && state.Text.Length>0)return;
        paused=isPaused;
        state.Text=paused?"已暂停":"录音中";
        ((IconButton)PauseButton).Glyph=paused?"\uE768":"\uE769";
        PauseButton.Text=paused?"继续":"暂停";
        tips.SetToolTip(PauseButton,PauseButton.Text);
        Invalidate();
    }
    protected override void OnPaint(PaintEventArgs e) {
        base.OnPaint(e);
        var g=e.Graphics;
        g.SmoothingMode=SmoothingMode.AntiAlias;
        for(int x=12;x<=16;x+=4)for(int y=21;y<=31;y+=5)
            g.FillEllipse(Brushes.SlateGray,x,y,2,2);
        using(var dot=new SolidBrush(paused?Color.Gold:Color.FromArgb(255,104,107)))
            g.FillEllipse(dot,28,21,10,10);
        using(var pen=new Pen(Color.FromArgb(65,76,94)))g.DrawLine(pen,232,16,232,36);
    }
    protected override void Dispose(bool disposing) {
        if(disposing)tips.Dispose();
        base.Dispose(disposing);
    }
}
