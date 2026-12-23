$(document).ready( function () {
    M.Tooltip.init(document.querySelectorAll('.tooltipped'));

    $('a.poster-upload').click(function(event){
        event.preventDefault();
        const form = $('form.season-poster-upload').first();
        const formData = new FormData(form[0]);
        if (!formData.has('file') || formData.get('file').size === 0) {
            new M.Toast({text: 'You must select a file to upload'});
            return;
        }
        const button = $(this);
        button.addClass('disabled');
        fetch('/season/poster', {
            method: 'POST',
            body: formData,
        }).then(response => response.json()).then(data => {
            new M.Toast({text: data.message});
            for (const error of data.errors) {
                new M.Toast({text: error});
            }
            if (data.errors.length === 0) {
                window.location.reload();
            }
        }).catch(error => {
            new M.Toast({text: error.message});
        }).finally(() => {
            button.removeClass('disabled');
        });
    });
});
