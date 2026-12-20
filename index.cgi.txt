#!/usr/bin/perl -w

# use CGI::Carp qw( fatalsToBrowser );

use CGI;

no warnings "all";

$| = -1;

require "../gameip.pl";
require "index.pl"; 
require "queville.pl";

$ProfileScript="profile.pl";
$PayMaxMsgs=5000;
$FreeMaxMsgs=100;
$NumRecip=7;

$FORM{'a'}=""; $FORM{'a1'}=""; $FORM{'a2'}="";
$FORM{'b'}=""; $FORM{'b1'}=""; $FORM{'b2'}="";
$FORM{'c'}=""; $FORM{'c1'}=""; $FORM{'c2'}=""; 
$FORM{'d'}=""; $FORM{'d1'}=""; $FORM{'d2'}=""; 
$FORM{'e'}=""; $FORM{'e1'}=""; $FORM{'e2'}="";
$FORM{'s'}=""; $FORM{'s1'}=""; $FORM{'s2'}="";

$FORM{'user'}="";

$b="";
$main="";
$numposts="";
$login=""; 
$userank="";
$lastlogin="";
$brutelevel=0;
$brutestamp=0;
$newemailbrute=0;
$newemailstamp=0;
$forgotstamp=0;
$newpass="";
$newpasscode="";
$newpassstamp=0;
$newpassbrute=0;

$id=0;
if ($ENV{'HTTP_REFERER'} =~ /play\-free\-online\-games\.com/) { $id=25; } 
if ($ENV{'HTTP_REFERER'} =~ /mcleodgaming\.com/) { $id=26; }
if ($ENV{'HTTP_REFERER'} =~ /free\-games\.com\.au/) { $id=27; }
if ($ENV{'HTTP_REFERER'} =~ /mpogd\.com/) { $id=28; }
if ($ENV{'HTTP_REFERER'} =~ /onlinegamesgallery\.com/) { $id=29; }
if ($ENV{'HTTP_REFERER'} =~ /t1tops\.com/) { $id=30; }
if ($ENV{'HTTP_REFERER'} =~ /moddb\.com/) { $id=31; }
if ($ENV{'HTTP_REFERER'} =~ /games\-top100\.com/) { $id=32; }
if ($id) {
  $f=0; if (-e "$datadir/topsites/$id-in.txt") {
    open (FILE, "$datadir/topsites/$id-in.txt");
    @ips=<FILE>;
    close FILE;
    foreach $ip (@ips) {
      chomp($ip);
      if ($ip eq $ENV{'REMOTE_ADDR'}) { $f=1; }
    }
  }
  if (!$f) {
    open (FILE, ">>$datadir/topsites/$id-in.txt");
    print FILE "$ENV{'REMOTE_ADDR'}\n";
    close FILE;
  }
}
$id=0;

if ($ENV{"REQUEST_METHOD"} eq 'GET') {
  $buffer = $ENV{'QUERY_STRING'};
} else {
  read(STDIN, $buffer, $ENV{'CONTENT_LENGTH'});
}

@pairs = split(/&/, $buffer);
foreach $pair (@pairs) {
  ($name, $value) = split(/=/, $pair);
  #if ($name ne "msg") {
    $value =~ tr/+/ /;
    $value =~ s/%39/=/g;
    $value =~ s/%0D/\\n/g;
    $value =~ s/%([a-fA-F0-9][a-fA-F0-9])/pack("C", hex($1))/eg;
  #}
  $FORM{$name} = $value;
  #print "$name = $value<p>";
}

$cstamp=time();
($sec,$min,$hour,$day,$month,$year) = (localtime($cstamp)); 
$timestamp=sprintf("%0.4d%0.2d%0.2d%0.2d%0.2d%0.2d",$year+1900,$month+1,$day,$hour,$min,$sec);
$currenttime=sprintf("%0.4d-%0.2d-%0.2d %0.2d:%0.2d:%0.2d",$year+1900,$month+1,$day,$hour,$min,$sec);

print "Content-type: text/html\n";
print "Cache-Control: no-cache, must-revalidate\n";
print "Pragma: no-cache\n\n";

#print "content-type:text/html\n";
#print "set-cookie: value=$value; path=$path; expires=$expire\n\n";

@cookies=split(/;/, $ENV{HTTP_COOKIE});
foreach $cookie (@cookies) {
  chomp($cookie);
  ($name, $value)=split(/=/, $cookie);
  $name =~ s/^\s+//; $value =~ s/^\s+//;
  $name =~ s/\s+$//; $value =~ s/\s+$//;
  $name =~ s/[^A-Za-z0-9]//g; $value =~ s/[^A-Za-z0-9]//g;
  if($name eq "session") { $cookiesession=$value; }
  if($name eq "recip") { $recip=$value; }
}

if ($cookiesession) {
  $session=$cookiesession;
} else {
  if ($FORM{'session'}) {
    $session=$FORM{'session'};
    $session=~s/[^A-Za-z0-9]//g;
  }
}

#print "session=$session cookie=$cookiesession";

$main=" ";

if ($session) {  
  if (-e "$datadir/sessions/$session.txt") {
    do "$datadir/sessions/$session.txt";
    $ip=$ENV{'REMOTE_ADDR'};
    if ($sessionip ne $ip) {
      $err.="Invalid session";
    } else {
      if ($cstamp>$expires) {
        $err.="Session Expired";
        unlink("$datadir/sessions/$session.txt");
      } else {
        $filename=$sessionuser;
        if (-e "$datadir/users/$filename.txt") {
          do "$datadir/users/$filename.txt";
          do "$ProfileScript";
          &getprofile(lc($username));
        } else {
          $err.="Nonexistant player";
        }
      }
    }
  } else {
    $err.="Invalid session";
  }
  if ($err) {
    print qq~\n<script>\n
    var today=new Date(); var expires=new Date(today.getTime()); var expires=expires.toGMTString(); document.cookie='session=\"\"; expires='+expires+'; path=/';
    \n</script>\n~;
    $FORM{'a'}=""; $login="";
    $main=qq~
    $main1 <div class="headline">LOGIN ERROR:</div>
    <p>&nbsp; &nbsp; <font color=red>$err</font><p><br> $main2~;
    require "$UserScript"; &login;
  } else {
    if ($cookiesession eq $session) {
      $login=" ";
    } else {
      $login="&session=$session";
    }
  }
}

$main=" ";

#print "session=$session cookie=$cookiesession";

#print "s=$status";

if ($FORM{'a'} eq "login") { require "$UserScript"; &login; }
elsif ($FORM{'a'} eq "login2") { require "$UserScript"; &login2; }

if (lc($status) =~ /ban/) {
  @statsplit=split(/\ /, $status);
  $main.=qq~$main1 LOGIN ERROR: <p> &nbsp; &nbsp;<font color=red>You have been banned~;
  if ($statsplit[1]) {
    $statsplit[1]=$statsplit[1]-$cstamp;
    if ($statsplit[1]>0) {
      $a=int($statsplit[1]/60)+1;
      if ($a<60) {
        $main.=" for $a minutes";
      } else {
        $a=int($statsplit[1]/(60*60))+1; 
        if ($a<24) {
           $main.=" for $a hours";
        } else {
          $a=int($statsplit[1]/(60*60*24))+1;
          $main.=" for $a days";
        }
      }
    }
  }
  $main.="</font> <p><br><br> $main2";
  $FORM{'a'}="logout";
}

# print "CharStatus=$CharStatus status=$status admin=$admin<br>";
# if ($admin) { $admin=0; if (lc($status) =~ /admin/) { $admin=1; }}

$mod=0; $admin=0;
if (lc($status) =~ /admin/) { $mod=1; $admin=1; }
if (lc($status) =~ /mod/) { $mod=1; }

$sysop=0;
if ($filename eq "joe") { $sysop=1; }
#if ($filename eq "outlaw") { $sysop=1; }
if ($filename eq "quaczar") { $sysop=1; }

$Paying=0;

if (-e "/$datadir/paying/$filename.lib") {
  do "/$datadir/paying/$filename.lib";
  if ($PayingExpires) {
    $b=$PayingExpires-$cstamp; 
    $b=$b+7200; ## two hour grace period
    $a=int($b/60);
    if ($a<1) { 
      $Paying=0;
      $PayingExpires=0;
      $PayingSubscribed=0;
      unlink "/$datadir/paying/$filename.lib";
      $main.=qq~$main1 <font color=red>Membership Expired!</font><p>Your membership has expired.
      To continue using the perks of membership, you must <a href="?a=pay$login">reactivate</a> your
      membership.<p>You can continue to play Queville for free without membership benefits for as 
      long as you like. <b>:</b> ) 
      <p><br><br> $main2 ~;
    }
  }
}

#print "CharStatus=$CharStatus status=$status admin=$admin mod=$mod<br>";

$crumbs=qq~<center><div class="crumbs"> &nbsp; &nbsp; <a class="white" href="?$login">Home</a>~;

if ($FORM{'a'} eq "logout") { require "$UserScript"; &logout; }
elsif ($FORM{'a'} eq "guides") { require "guides.pl"; &guides; }
elsif ($FORM{'a'} eq "tricks") { require "tricks.pl"; &tricks; }
elsif ($FORM{'a'} eq "search") { require "search.pl"; &search; }
elsif ($FORM{'a'} eq "forums") { require "forums.pl"; &forums; }
elsif ($FORM{'a'} eq "profile") { require "$ProfileScript"; &profile; }
elsif ($FORM{'a'} eq "myprofile") { require "$ProfileScript"; &myprofile;}
elsif ($FORM{'a'} eq "editprofile") { require "$ProfileScript"; &editprofile; }
elsif ($FORM{'a'} eq "adminpro") { require "$ProfileScript"; &adminpro; }
elsif ($FORM{'a'} eq "clan") { require "clan.pl"; &clan; }
elsif ($FORM{'a'} eq "align") { require "align.pl"; &align; }
elsif ($FORM{'a'} eq "voidalign") { require "align.pl"; &voidalign; }
elsif ($FORM{'a'} eq "myalign") { require "align.pl"; &myalign; }
elsif ($FORM{'a'} eq "movealign") { require "align.pl"; &movealign; }
elsif ($FORM{'a'} eq "moderate") { require "moderate.pl"; &moderate; }
elsif ($FORM{'a'} eq "mpanel") { require "moderate.pl"; &mpanel; }
elsif ($FORM{'a'} eq "sysop") { require "sysop.pl"; &sysop; }
elsif ($FORM{'a'} eq "badlinks") { require "badlinks.pl"; &badlinks; }
elsif ($FORM{'a'} eq "topsites") { require "topsites.pl"; &topsites; }
elsif ($FORM{'a'} eq "servers") { require "servers.pl"; &servers; }
elsif ($FORM{'a'} eq "players") { require "players.pl"; &players; }
elsif ($FORM{'a'} eq "msgs") { require "messages3.pl"; &messages; }
elsif ($FORM{'a'} eq "admin") { require "admin.pl"; &admin; }
elsif ($FORM{'a'} eq "tos") { require "$UserScript"; &tos; }
elsif ($FORM{'a'} eq "register") { require "$UserScript"; &register; }
elsif ($FORM{'a'} eq "register2") { require "$UserScript"; &register2; }
elsif ($FORM{'a'} eq "register3") { require "$UserScript"; &register3; }
elsif ($FORM{'a'} eq "confirm") { require "$UserScript"; &confirm; }
elsif ($FORM{'a'} eq "forgot") { require "$UserScript"; &forgot; }
elsif ($FORM{'a'} eq "news") { require "news.pl"; &news; }
elsif ($FORM{'a'} eq "scores") { 
  if ($admin) {
    require "scores2.pl"; &scores;
  } else {
    require "scores.pl"; &scores;
  }
}
elsif ($FORM{'a'} eq "reports") { require "reports.pl"; &reports; }
elsif ($FORM{'a'} eq "pay") { require "paying.pl"; &paying; }
elsif ($FORM{'a'} eq "paid") { require "paying.pl"; &paid;
}
else {
  #
  # homepage
  #
  
  if ($FORM{'a'} ne "login") {
    if ($FORM{'a'} ne "login3") {   
      #require "forums.pl"; &forums;

      if ($day==1 || $day==2) {
        $main.=qq~$main1 <p><br><center><font color=red>***</font> TOP SITE RESETS TODAY!!! <font color=red>***</font>
        <p>The 'toplists' all reset today ... do us a favor and VOTE for Queville!
        <br>You will help bring new players to our game to make it even more fun!<p>~;
        
        do "topsites.pl";
        open (FILE, "$datadir/topsites/list.txt");
        @topsites=<FILE>;
        close FILE;
        foreach $site (@topsites) {
          chomp($site);
          &splittopsite($site);
          if ($TopIn<1) { if ($TopOut>$MaxTopOut) { $TopEnabled=0; }}          
          if ($TopEnabled) {
            if ($TopReset==1) {
              $main.=qq~<a href="$htmlurl/cgi-bin/out.cgi?id=$TopNum" target="_blank"><img src="$TopButton" border=0 width=88 height=31></a> &nbsp; ~;
            }
          }
        }
       
        $main.=qq~<p><br>$main2~;
      }  
      
      ## <a href="http://www.mmorpgtoplist.com/in.php?site=38042"><img src="http://www.mmorpgtoplist.com/vote.jpg" border=0 height=31 width=88></a>
     
      #$main.=qq~$main1 <p><br><center>
      #<font color=red>***</font>
      #QUEVILLE: FREE ONLINE MULTIPLAYER GAME
      #<font color=red>***</font>
      #<p align=center><br>
      #<img name="play" src="http://queville.com/images/play_a.gif" onMouseOver="document.images.play.src='http://queville.com/images/play_b.gif';" onMouseOut="document.images.play.src='http://queville.com/images/play_a.gif';" onClick="document.location='$gameurl';">
      #<!--<font color=red>Sorry, game server is currently offline.</font>-->
      #<p align=center><br>
      #<font color=navy size=+1><b>
      
      #<!--There are </script> players playing now.<br>-->

      #<div id="playersplaying">Checking server for players...</div>
      #By playing, you agree to <a href="?a=tos$login">Terms Of Service</a>.
      #<p><br>
      #The last time I checked, players<br>have played this server a cumulative time of:<p>
      #<script>
      #document.write(played);
      #</script>
      #$main2<p>~;

      if ($login) {
        $crumbslogin=$crumbs;
        $LoadClient="No"; $ListNews="Yes"; $ListServers="Yes"; $ListThreads="New"; $MailMe="Once"; ## default options
        if (-e "$datadir/opts/$filename.txt") {
          open (FILE, "$datadir/opts/$filename.txt");
          chomp($LoadClient=<FILE>);
          chomp($ListNews=<FILE>);
          chomp($ListServers=<FILE>);
          chomp($ListThreads=<FILE>);
          chomp($MailMe=<FILE>);
          chomp($WhoCan=<FILE>);
          chomp($MailUpdates=<FILE>);
          close FILE;
        }
        
        if ($LoadClient eq "Yes") {
          $FORM{'c'}="2";
          $FORM{'d'}="";
          do "servers.pl";
          &servers;          
        } else {
          if ($ListNews eq "Yes") {
            open (FILE, "$datadir/news/homepage.txt");
            chomp($title=<FILE>);
            chomp($datestamp=<FILE>);
            chomp($cat=<FILE>);
            close FILE;
            require "news.pl";
            &displaynews;
          }
          if ($ListServers eq "Yes") {
            require "servers.pl";
            &fastservers;
          }
          if ($ListThreads eq "New") {
            require "search.pl";
            $FORM{'new'}="yes";
            &search;
          }
          if ($ListThreads eq "Mine") {
            require "search.pl";
            $FORM{'b'}="forums";
            $FORM{'user'}=$username;
            &search;
          }
          $crumbs=$crumbslogin;
        }
      } else {
        $FORM{'c'}=~s/[^0-9]//g;
        $main.=qq~ <p> $main1
        <table border=0>
         <tr><td width=250 valign=top align=center>
          <p align=left><font color=purple>An Epic Tale Of...
          <p align=right>...Romance and Adventure!</font>
          <p align=center><img src="http://queville.com/quevillev10.gif">
          <p>
          Hunt food, smith weapons,
          <br>and prepare for battle - can
          <br>you stop the Evil Que from<br>
          taking over the entire game?
          <p> Browser based multi-player
          fantasy role-playing game that requires no downloads or plug-ins! Free to play forever!
          <p> 
          <!--
          <p><form method="post"><input type=hidden name="a" value="register3"><table>
          <tr><td align=right>Name:</td><td><input type=text name="name" value=""></td></tr>
          <tr><td align=right>Password:</td><td><input type=password name="pswd" value=""></td></tr>
          <tr><td align=right>Confirm:</td><td><input type=password name="pswd2" value=""></td></tr>
          <tr><td> </td><td align=center><p><br><input type="image" src="$images/buttons/b_create.gif"><p></td></tr>
          </table></form>
          -->
          </td>
          <td width=50 valign=top align=center> &nbsp; </td>
          <td width=250 valign=top align=center><font color=purple>Existing Players Login:</font>
          <p><form method="post"><input type=hidden name="a" value="login2"><table><tr>
          <td align=right>Name:</td><td><input type=text name="name" value=""></td></tr><tr>
          <td align=right>Password:</td><td><input type=password name="pswd" value=""></td></tr><tr><td> </td><td align=center>
          <p><br><input type="image" src="$images/buttons/b_login.gif"></tr><tr><td colspan=2 align=center>
          <script>
          document.write('<p><br><input type=\"checkbox\" name=\"cookies\" value=\"yes\" checked> Use cookie to store session');
          </script>    
          </td></tr><tr><td colspan=2 align=center><p><br><a href="?a=register">New user Sign Up</a><br><a href="?a=forgot">Forgot your password?</a>
          </td></tr></table></form></td></tr>
        </table> $main2 
        <p>
        <iframe src="@servurl[2]?&create=1$login" width=620 height=459 border=0 frameborder=0 scrolling=no style="positiom:relative;left:-50px;"></iframe>
        <p>
         ~;
      }
    }
  }
  
  #<table border=0 width=100%><tr>
  #<td width=49%>
  # $main1
  # <center><p align=center><font color=purple>Recent Posts:</font>~;
  # recent posts go here~;
  #
  #$main.=qq~
  # $main2</td><td width=10>&nbsp;</td><td width=49%>
  # $main1<center><p align=center><font color=purple>Magic News:</font>  
  # $main2</tr></table><p>~;
  
}

$crumbs.="</div>";

if ($login) {
  $newmsgs=0;
  do lc("$datadir/messages/$username.lib");
  $loginlinks=qq~$sidebar1 <p><br>$username <p><a href="?a=msgs$login">$newmsgs new</a><br><a href="?a=msgs$login">messages</a>~;
  $Paying=0; if (-e "/$datadir/paying/$filename.lib") { do "/$datadir/paying/$filename.lib"; }
  $maxmsgs=$FreeMaxMsgs; 
  if ($Paying) { $maxmsgs=$PayMaxMsgs; }
  if ($MsgTotal>$maxmsgs) { $loginlinks.=qq~<p><a href="?a=msgs$login"><img src="$images/buttons/b_full.gif" border=0></a><p>~; }
  if (-e "$datadir/align/$filename-new.txt") { $loginlinks.=qq~<p><a href="?a=myalign$login">New Allies!</a>~; } 
  $loginlinks.=qq~<p><a href="?a=logout$login"><img src="$images/buttons/b_logout.gif" border=0></a><p>~;
  if ($Paying) {
    $loginlinks.=qq~<a href="?a=pay$login"><img src="http://queville.com/items/OL0.gif" border=0></a>~;
  } else {
    $loginlinks.=qq~<a href="?a=pay$login"><img src="http://queville.com/items/OL0.gif" border=0></a>~;
  }
  $loginlinks.=qq~$sidebar2~;
} else {  
  $loginlinks=qq~$sidebar1 <p><br><a href="?a=login">Login</a> <p>New Users:<br><a href="?a=register">Register</a><p>$sidebar2~;
}

$a="";

if ($login) { $a=qq~<p><a href=?a=myprofile$login>My Profile</a><br><a href=?a=myalign$login>My Alliances</a>~; }

if ($mod) {
  $a.=qq~<p><a href="?a=mpanel$login">Mod Panel</a>~;
  if ($sysop) { $a.=qq~<br><a href="?a=sysop$login">SysOp Panel</a>~; }
  if ($admin) { $a.=qq~<br><a href="?a=admin$login">Admin Panel</a>~; }
  if ($sysop) { $a.=qq~<p><a href="?a=reports$login">Reports</a>~; }
  if ($sysop) { $a.=qq~<br><a href="?a=players$login">Player Files</a>~; }
}

$menu=qq~$sidebar1<p><br><a href="http://queville.com/cgi-bin/forums/index.cgi?a=servers&c=2$login">Play Now!</a>
<p><a href=?a=scores$login>High Scores</a>
<br><a href="?a=clan$login">Clan Scores</a>
<p><a href=?a=forums$login>Forums</a>
<br><a href=?a=news$login>Read News</a>
<br><a href=?a=servers$login>Servers</a>

<p><a href=?a=guides$login>Guides</a>
<br><a href=?a=guides&b=queville&c=read&d=8$login>World Map</a>
<br><a href=?a=guides&b=queville&c=read&d=9$login>Snapshots</a>

<!--<br><a href=http://queville.com/index_links.htm>Links</a>--> $a
$sidebar2~;

$links=qq~<p>
<table border=0 cellpadding=0 cellspacing=0 width=120>
<tr height=3 style="background-image: url('http://queville.com/images/POPUP5.gif');"><td> </td></tr>
<tr style="background-image: url('http://queville.com/images/POPUP6.gif');"><td align=center><p>$sidebar1
<p><img src="$images/blank.gif" height=1 width=1><p style="position:relative; left:15;"><iframe src="http://www.facebook.com/plugins/like.php?href=http%3A%2F%2Fqueville.com&amp;layout=button_count&amp;show_faces=true&amp;width=90&amp;action=like&amp;font&amp;colorscheme=light&amp;height=21" scrolling="no" frameborder="0" style="border:none; overflow:hidden; width:90px; height:21px;" allowTransparency="true"></iframe><p>~;

$linknum=0;
open (FILE, "$datadir/topsites/list.txt");
while (<FILE>) {
  $reciplink=$_;
  $linknum++;
  if ($linknum>$recip) {
    if ($NumRecip) {
      ($TopNum, $TopName, $TopURL, $TopButton, $TopEnabled, $TopReset, $TopWeight, $TopIn, $TopOut) = split(/\|/,$reciplink);
      if ($TopEnabled) {
        if ($TopOut>9 && $TopIn<1) {} else {
          $links.=qq~<p><a href="$htmlurl/cgi-bin/out.cgi?id=$TopNum" target="_blank"><img src="$TopButton" border=0 height=31 width=88></a>~;
          $NumRecip--;
        }
      }
    }
  }
}
close FILE;

if ($login eq " ") {
  if ($NumRecip) {
   $recip=0;
  } else {
   $recip++;
  }
  print qq~\n<script>\n
  var today=new Date(); var expires=new Date(today.getTime()+(86400000)); var expires=expires.toGMTString(); document.cookie='recip=$recip; expires='+expires+'; path=/';
  \n</script>\n~;
}

if ($admin) {
 $links.=qq~<p><a href="http://www.prchecker.info/" title="Free Page Rank Tool" target="_blank"><img src="http://pr.prchecker.info/getpr.php?codex=aHR0cDovL3F1ZXZpbGxlLmNvbQ==&tag=1" alt="Free Page Rank Tool" style="border:0;" /></a>~;
}

$links.=qq~ <p><a href="?a=guides&b=other&c=read&d=1$login">More Links</a><p> $sidebar2 </td></tr>
<tr height=3 style="background-image: url('http://queville.com/images/POPUP7.gif');"><td> </td></tr>
</table>
~;

# Hunt food, smith weapons, and prepare for battle! Can you stop the Evil Que from taking over the entire game? Browser based multi-player fantasy role-playing game that requires no downloads or plug-ins! Free to play forever! 
# http://queville.com/queville-468x60-animated.gif

$search=qq~$sidebar1 <p><br><form><input type=hidden name="a" value="search"><input type=text name="b" value="" size=10><input type=hidden name="session" value="$session"><p><input type="image" name="preview" src="$images/buttons/b_search.gif"></form><p><a href="?a=search$login">Advanced</a> $sidebar2~;

$serverstats="";

if ($admin) {
 $serverstats=qq~$sidebar1 <p><a href="http://www.prchecker.info/" title="Free Page Rank Tool" target="_blank">
 <img src="http://pr.prchecker.info/getpr.php?codex=aHR0cDovL3F1ZXZpbGxlLmNvbQ==&tag=1" alt="Free Page Rank Tool" style="border:0;" /></a> $sidebar2~;
}

if ($error) { $main.=qq~$main1 <font color=red>ERROR!</font><p>$error $main2~; }
if ($pagedescription eq "") { $pagedescription="$defaultdescription"; }
if ($Paying) {
  $userfile=$filename;
  do "$ProfileScript";
  &LoadOptions;
  if ($DisplayAds eq "No") { $ad1=""; $ad2=""; }
}

if ($main =~ /\<\!\-\-topsites\-\-\>/) {
  if ($FORM{'c'} ne "write") {
    open (FILE, "$datadir/topsites/topsites.txt");
    @tophtml=<FILE>;
    close FILE;
    $main =~ s/\<\!\-\-topsites\-\-\>/@tophtml/g;
  }
}

if ($main =~ /\<\!\-\-topbuttons\-\-\>/) {
  if ($FORM{'c'} ne "write") {
    open (FILE, "$datadir/topsites/topbuttons.txt");
    @tophtml=<FILE>;
    close FILE;
    $main =~ s/\<\!\-\-topbuttons\-\-\>/@tophtml/g;
  }
}

open (FILE, "$datadir/template.htm");
while (<FILE>) {
  $line=$_; chomp($line);
  $line =~ s/\$images/$images/g;
  $line =~ s/\$login/$login/g;
  $line =~ s/<!--ad1-->/$ad1/g;
  $line =~ s/<!--ad2-->/$ad2/g;
  $line =~ s/<!--title-->/$pagetitle/g;
  $line =~ s/<!--description-->/$pagedescription/g;
  $line =~ s/<!--crumbs-->/$crumbs/g;
  $line =~ s/<!--menu-->/$menu/g;
  $line =~ s/<!--search-->/$search/g;
  $line =~ s/<!--serverstats-->/$serverstats/g;
  $line =~ s/<!--main-->/$main/g;
  $line =~ s/<!--login-->/$loginlinks/g;
  $line =~ s/<!--links-->/$links/g;
  $line =~ s/<!--script-->/$script/g;
  print "$line\n";
}
close (FILE);



1;
